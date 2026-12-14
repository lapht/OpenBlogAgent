import type { EnvSchema } from "@openblog/config";
import type { ArticleGenerationWorkflow, MemoryPort } from "@openblog/graph";
import type { ILogger } from "@openblog/logger";
import type { Notifier } from "@openblog/notify";
import type { CalendarEntry, CalendarStore, CandidateRecord } from "@openblog/storage";

import { AUTOPILOT_ACTOR, type AutopilotEvent } from "./autopilot";
import type { AutopilotGuard } from "./autopilot-guard";
import type { ResearchService } from "./research";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** A target that schedules natively gets an article this long before its slot (ADR-067). */
export const CALENDAR_LEAD_MS = DAY_MS;
/** A slot missed by up to this long (the container was off) is still filled, late. */
export const CALENDAR_GRACE_MS = 12 * HOUR_MS;
/** Slots of one day, when the week has more articles than publishing days, are this far apart. */
export const SLOT_SPACING_MINUTES = 180;
/** Slots are looked for this far ahead. */
const HORIZON_MS = 14 * DAY_MS;
const DEFAULT_TIME = "09:00";
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

/**
 * Whether the publishing calendar runs (ADR-067): the autopilot publishes by itself, a buffer is
 * wanted and a rhythm says when.
 */
export function calendarActive(config: EnvSchema): boolean {
  return (
    config.OPENBLOG_AUTOPILOT &&
    config.OPENBLOG_PUBLICATION_POLICY === "publish_if_gate_passes" &&
    config.OPENBLOG_CALENDAR_BUFFER > 0 &&
    (config.OPENBLOG_POSTS_PER_WEEK !== undefined || config.OPENBLOG_PUBLISH_DAYS !== undefined)
  );
}

/** The slots of one week as (weekday from Monday = 0, minute of the day), in order (pure). */
export function weeklySlots(
  config: Pick<
    EnvSchema,
    "OPENBLOG_POSTS_PER_WEEK" | "OPENBLOG_PUBLISH_DAYS" | "OPENBLOG_PUBLISH_TIME"
  >
): Array<{ day: number; minutes: number }> {
  const perWeek = config.OPENBLOG_POSTS_PER_WEEK;
  const days = config.OPENBLOG_PUBLISH_DAYS
    ? [...new Set(config.OPENBLOG_PUBLISH_DAYS.map((day) => WEEKDAYS.indexOf(day)))].sort()
    : spreadDays(perWeek ?? 7);
  const [hours, minutes] = (config.OPENBLOG_PUBLISH_TIME ?? DEFAULT_TIME).split(":").map(Number);
  const first = hours! * 60 + minutes!;
  const perDay = perWeek && perWeek > days.length ? Math.ceil(perWeek / days.length) : 1;
  const slots: Array<{ day: number; minutes: number }> = [];
  for (const day of days) {
    for (let index = 0; index < perDay; index += 1) {
      const at = first + index * SLOT_SPACING_MINUTES;
      if (at < 24 * 60) slots.push({ day, minutes: at });
    }
  }
  return perWeek === undefined ? slots : slots.slice(0, perWeek);
}

/** `count` days spread over the week, Monday first: 3 gives Monday, Wednesday, Friday. */
function spreadDays(count: number): number[] {
  if (count >= 7) return [0, 1, 2, 3, 4, 5, 6];
  return Array.from({ length: count }, (_, index) => Math.floor((index * 7) / count));
}

/** Milliseconds the zone is ahead of UTC at `instant`. */
function zoneOffsetMs(instant: number, timeZone?: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric"
    })
      .formatToParts(new Date(instant))
      .map((part) => [part.type, part.value])
  ) as Record<string, string>;
  const local = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );
  return local - Math.floor(instant / 1000) * 1000;
}

/** The instant of a local wall-clock time in `timeZone` (DST included). */
function zonedInstant(localMs: number, timeZone?: string): number {
  let instant = localMs - zoneOffsetMs(localMs, timeZone);
  instant = localMs - zoneOffsetMs(instant, timeZone);
  return instant;
}

/** The calendar's slots from `from` to `to`, ascending, in the schedule's time zone (pure). */
export function slotsBetween(config: EnvSchema, from: Date, to: Date): Date[] {
  const template = weeklySlots(config);
  const timeZone = config.OPENBLOG_TIMEZONE;
  // The local date of `from`, one day earlier to be safe; days are walked as local midnights.
  const localFrom = from.getTime() + zoneOffsetMs(from.getTime(), timeZone);
  const startDay = Math.floor(localFrom / DAY_MS) - 1;
  const slots: Date[] = [];
  for (let day = startDay; day * DAY_MS <= to.getTime() + 2 * DAY_MS; day += 1) {
    // 1970-01-01 was a Thursday (3 counting from Monday).
    const weekday = (((day + 3) % 7) + 7) % 7;
    for (const slot of template) {
      if (slot.day !== weekday) continue;
      const at = zonedInstant(day * DAY_MS + slot.minutes * 60_000, timeZone);
      if (at >= from.getTime() && at <= to.getTime()) slots.push(new Date(at));
    }
  }
  return slots.sort((a, b) => a.getTime() - b.getTime());
}

/** What the dashboard shows of the calendar. */
export interface CalendarView {
  active: boolean;
  buffer: { size: number; ready: number };
  timezone: string;
  /** The next slots (two weeks), with the article that took each, if any. */
  slots: Array<{
    at: string;
    entry: Pick<CalendarEntry, "workflowId" | "title" | "news" | "status" | "link"> | null;
  }>;
  /** Ready articles that have no slot yet, next first. */
  ready: CalendarEntry[];
  /** The latest articles that went live through the calendar. */
  recent: CalendarEntry[];
}

export interface PublishingCalendar {
  readonly active: boolean;
  /** True while fewer articles than the buffer are ready or scheduled ahead. */
  needsArticle(): boolean;
  /** Keeps a run that passed the checks (held) for the next free slot. */
  add(workflowId: string, candidate: CandidateRecord | null, title: string | null): void;
  /**
   * Publishes what is due: scheduled posts whose slot passed are checked, stale news is discarded,
   * free slots of the next day get the next ready article. Never throws.
   */
  tick(events: AutopilotEvent[]): Promise<void>;
  view(): CalendarView;
}

export interface PublishingCalendarOptions {
  config: EnvSchema;
  store: CalendarStore;
  workflow: ArticleGenerationWorkflow;
  memory: MemoryPort;
  research: Pick<ResearchService, "retire">;
  /** Whether the default publisher keeps future posts scheduled by itself. */
  canSchedule(): boolean;
  guard?: Pick<AutopilotGuard, "verifyPost" | "publishFailed" | "status">;
  notifier?: Notifier;
  logger: ILogger;
  clock: () => Date;
}

/** Whether a news article is too old to publish at `at`. */
function stale(entry: CalendarEntry, at: Date, maxAgeDays: number): boolean {
  if (!entry.news || !entry.newsDate) return false;
  return at.getTime() - new Date(entry.newsDate).getTime() > maxAgeDays * DAY_MS;
}

export function createPublishingCalendar(options: PublishingCalendarOptions): PublishingCalendar {
  const { config, store, workflow, memory, logger, clock } = options;
  const active = calendarActive(config);
  const size = config.OPENBLOG_CALENDAR_BUFFER;

  /** Ready articles and those scheduled for a slot still ahead. */
  function ahead(now: Date): number {
    return (
      store.list(["ready"], 1000).length +
      store
        .list(["scheduled"], 1000)
        .filter((entry) => entry.slotAt && new Date(entry.slotAt).getTime() > now.getTime()).length
    );
  }

  /** Free slots from `now - grace` on, ascending. */
  function freeSlots(now: Date): Date[] {
    const from = new Date(now.getTime() - CALENDAR_GRACE_MS);
    const taken = new Set(store.takenSlots(from));
    return slotsBetween(config, from, new Date(now.getTime() + HORIZON_MS)).filter(
      (slot) => !taken.has(slot.toISOString())
    );
  }

  async function discard(entry: CalendarEntry, reason: string, events: AutopilotEvent[]) {
    try {
      await workflow.discard(entry.workflowId, { discardedBy: AUTOPILOT_ACTOR, reason });
    } catch (error) {
      logger.warn("Calendar could not discard a run", {
        workflowId: entry.workflowId,
        error: error instanceof Error ? error.message : String(error)
      });
    }
    if (entry.candidateId) {
      try {
        options.research.retire(entry.candidateId, {
          by: AUTOPILOT_ACTOR,
          reason: `Run discarded: ${reason}`
        });
      } catch {
        // Someone acted on the candidate meanwhile: the run's discard is what matters.
      }
    }
    store.update(entry.workflowId, { status: "discarded", detail: reason }, clock());
    events.push({
      action: "discarded",
      workflowId: entry.workflowId,
      ...(entry.candidateId ? { candidateId: entry.candidateId } : {}),
      detail: reason
    });
  }

  /**
   * Approves the article for `slot`, kept scheduled by the target when `scheduled`; false when the
   * publish failed (it stays ready).
   */
  async function publish(
    entry: CalendarEntry,
    slot: Date,
    scheduled: boolean,
    events: AutopilotEvent[]
  ): Promise<boolean> {
    const now = clock();
    let result;
    try {
      result = await workflow.approve(entry.workflowId, {
        approvedBy: AUTOPILOT_ACTOR,
        publishAt: slot.toISOString(),
        ...(scheduled ? { schedule: true } : {})
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      // Approved meanwhile by a person (or by a crashed earlier call that did publish).
      const code = (error as { code?: string }).code;
      store.update(
        entry.workflowId,
        code === "already_published"
          ? { status: "published", slotAt: slot.toISOString() }
          : { detail },
        now
      );
      logger.warn("Calendar could not publish an article", {
        workflowId: entry.workflowId,
        error: detail
      });
      return code === "already_published";
    }
    if (result.status !== "published") {
      const failure = result.failure ?? { code: "publish_failed", message: "Not published" };
      store.update(entry.workflowId, { detail: failure.message }, now);
      logger.warn("Calendar publish failed; retried at the next call", {
        workflowId: entry.workflowId,
        code: failure.code
      });
      await options.guard?.publishFailed(failure, events);
      return false;
    }
    const link = result.publishResult.metadata?.link;
    store.update(
      entry.workflowId,
      {
        status: scheduled ? "scheduled" : "published",
        slotAt: slot.toISOString(),
        link: typeof link === "string" ? link : null,
        detail: null
      },
      now
    );
    events.push({
      action: scheduled ? "scheduled" : "published",
      workflowId: entry.workflowId,
      detail: `${result.title}: ${scheduled ? `scheduled for ${slot.toISOString()}` : "live now"}`
    });
    logger.info(scheduled ? "Calendar scheduled an article" : "Calendar published an article", {
      workflowId: entry.workflowId,
      slot: slot.toISOString()
    });
    if (!scheduled) await wentLive(store.get(entry.workflowId)!, result.slug, events);
    return true;
  }

  /** A post that just went live: the post-publish check, then the `published` notification. */
  async function wentLive(entry: CalendarEntry, slug: string | null, events: AutopilotEvent[]) {
    if (entry.link && slug && options.guard) {
      const reverted = await options.guard.verifyPost(
        entry.workflowId,
        { link: entry.link, title: entry.title, slug },
        events
      );
      if (reverted) {
        store.update(entry.workflowId, { status: "reverted" }, clock());
        return;
      }
    }
    await options.notifier
      ?.notify({
        event: "published",
        workflowId: entry.workflowId,
        ...(entry.title ? { title: entry.title } : {}),
        status: "published"
      })
      .catch(() => undefined);
  }

  async function tick(events: AutopilotEvent[]): Promise<void> {
    const now = clock();

    // Scheduled posts whose slot came: the target put them live; check them like any other.
    for (const entry of store.list(["scheduled"], 1000)) {
      if (!entry.slotAt || new Date(entry.slotAt).getTime() > now.getTime()) continue;
      store.update(entry.workflowId, { status: "published" }, now);
      const article = await memory.getRunArticle?.(entry.workflowId);
      await wentLive(store.get(entry.workflowId)!, article?.article?.slug ?? null, events);
    }

    // A person approved, rejected or discarded a ready article: it leaves the calendar.
    for (const entry of store.list(["ready"], 1000)) {
      const stored = await memory.loadWorkflow(entry.workflowId);
      if (stored?.status === "awaiting_approval") continue;
      store.update(
        entry.workflowId,
        {
          status: stored?.status === "published" ? "published" : "discarded",
          detail: `The run is ${stored?.status ?? "gone"}: someone acted on it`
        },
        now
      );
    }

    // A blog that refuses the credentials gets nothing until the probe says it is back.
    if (options.guard?.status().pause?.reason === "publisher_refused") return;

    const free = freeSlots(now);
    const maxAge = config.OPENBLOG_CALENDAR_NEWS_MAX_AGE_DAYS;
    const immediate = config.OPENBLOG_CALENDAR_NEWS_IMMEDIATE;
    const queue: CalendarEntry[] = [];
    for (const entry of store.list(["ready"], 1000)) {
      // News takes the first free slot (or now): too old by then, it is not published.
      const at = immediate ? now : (free[0] ?? now);
      if (stale(entry, at, maxAge)) {
        await discard(
          entry,
          `The news is more than ${maxAge} day${maxAge === 1 ? "" : "s"} old (${entry.newsDate})`,
          events
        );
        continue;
      }
      queue.push(entry);
    }
    // News first, the oldest news first; then the article ready the longest.
    queue.sort((a, b) =>
      a.news !== b.news
        ? a.news
          ? -1
          : 1
        : a.news
          ? (a.newsDate ?? "").localeCompare(b.newsDate ?? "")
          : a.readyAt.localeCompare(b.readyAt)
    );

    if (immediate) {
      while (queue[0]?.news && free.length > 0) {
        const entry = queue.shift()!;
        // It uses up the next slot, so the rhythm stays what the user chose.
        if (!(await publish(entry, free.shift()!, false, events))) return;
      }
    }

    const canSchedule = options.canSchedule();
    for (const slot of free) {
      const entry = queue[0];
      if (!entry) return;
      const dueIn = slot.getTime() - now.getTime();
      if (dueIn > CALENDAR_LEAD_MS) return;
      // A target without scheduling gets the article when its slot comes.
      if (dueIn > 60_000 && !canSchedule) return;
      queue.shift();
      if (!(await publish(entry, slot, dueIn > 60_000, events))) return;
    }
  }

  return {
    active,

    needsArticle: () => active && ahead(clock()) < size,

    add(workflowId, candidate, title) {
      const news = candidate?.brief?.articleType === "news";
      store.add(
        {
          workflowId,
          candidateId: candidate?.id ?? null,
          title,
          news,
          newsDate: news ? (candidate?.publishedAt ?? candidate?.collectedAt ?? null) : null
        },
        clock()
      );
    },

    async tick(events) {
      if (!active) return;
      try {
        await tick(events);
      } catch (error) {
        logger.error("Calendar tick failed", {
          error: error instanceof Error ? error.message : String(error)
        });
      }
    },

    view() {
      const now = clock();
      const slots = slotsBetween(config, now, new Date(now.getTime() + HORIZON_MS));
      const taken = new Map(
        store
          .list(["scheduled", "published", "reverted"], 1000)
          .filter((entry) => entry.slotAt)
          .map((entry) => [entry.slotAt!, entry])
      );
      return {
        active,
        buffer: { size, ready: ahead(now) },
        timezone: config.OPENBLOG_TIMEZONE ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        slots: slots.map((slot) => {
          const entry = taken.get(slot.toISOString());
          return {
            at: slot.toISOString(),
            entry: entry
              ? {
                  workflowId: entry.workflowId,
                  title: entry.title,
                  news: entry.news,
                  status: entry.status,
                  link: entry.link
                }
              : null
          };
        }),
        ready: store.list(["ready"], 50),
        recent: store.recent(10)
      };
    }
  };
}
