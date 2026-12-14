import { randomUUID } from "node:crypto";
import os from "node:os";

import type { EnvSchema } from "@openblog/config";
import type { ArticleGenerationWorkflow, ArticleWorkflowResult, MemoryPort } from "@openblog/graph";
import type { ILogger } from "@openblog/logger";
import type { Notifier } from "@openblog/notify";
import type {
  AutopilotStore,
  CandidateRecord,
  SchedulerRunRecord,
  SchedulerStore
} from "@openblog/storage";
import { articleBriefSchema, formatBriefIssues, MAX_BRIEF_SOURCES } from "@openblog/types";

import { AUTOPILOT_ACTOR, createAutopilot, type AutopilotEvent } from "./autopilot";
import {
  createAutopilotGuard,
  type AutopilotGuardOptions,
  type AutopilotPause,
  type RevertedPost
} from "./autopilot-guard";
import {
  createPublishingCalendar,
  type CalendarView,
  type PublishingCalendarOptions
} from "./calendar";
import type { ProfileService } from "./profile";
import type { StatsService } from "./stats";
import type { TopicSelector } from "./selection";
import type { SitePostService } from "./site-posts";
import type { CollectOutcome, ResearchService } from "./research";

const LOCK_NAME = "schedule-run-once";
const DAY_MS = 86_400_000;
/** Candidates the autopilot tries in one call when the earlier ones are discarded or duplicates. */
const AUTOPILOT_CANDIDATES_PER_CALL = 3;
/** Pages found automatically to ground a candidate's article, besides its own (ADR-064). */
export const AUTO_SOURCES_PER_ARTICLE = 3;

export type LimitReason =
  | "outside_window"
  | "not_publishing_day"
  | "before_publish_time"
  | "already_ran_today"
  | "max_posts_per_week"
  | "max_runs_per_day"
  | "max_cost_per_day"
  | "max_cost_per_month"
  | "waiting_for_retry"
  | "autopilot_paused"
  | "buffer_full";

/** Reasons that are the normal shape of a schedule, not news: no notification. */
const ROUTINE_LIMITS: readonly LimitReason[] = [
  "outside_window",
  "not_publishing_day",
  "before_publish_time",
  "already_ran_today",
  "max_posts_per_week",
  "waiting_for_retry",
  "autopilot_paused",
  "buffer_full"
];

/** Limits that only pace new articles: the autopilot still finishes the runs it started. */
const RHYTHM_LIMITS: readonly LimitReason[] = [
  "not_publishing_day",
  "before_publish_time",
  "already_ran_today",
  "max_posts_per_week",
  "buffer_full"
];

/** Weekday, minute of the day and the instants of local midnight and month start in `timeZone`. */
export function zonedClock(now: Date, timeZone?: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      weekday: "short",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric"
    })
      .formatToParts(now)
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
  // Offset of the zone at this instant (DST included); good for midnight and month start too,
  // except on the rare day a DST change happens before midnight.
  const offset = local - Math.floor(now.getTime() / 1000) * 1000;
  const midnight = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
  const monthStart = Date.UTC(Number(parts.year), Number(parts.month) - 1, 1);
  return {
    weekday: parts.weekday!.toLowerCase().slice(0, 3),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
    startOfDay: new Date(midnight - offset),
    startOfMonth: new Date(monthStart - offset)
  };
}

interface Common {
  /** Runs found abandoned by a dead process and marked `interrupted`. */
  recovered: string[];
  /** Present when `collect` was asked for. */
  collected?: CollectOutcome["counts"];
  /** With `OPENBLOG_AUTOPILOT`: what the autopilot decided during the call (ADR-058). */
  autopilot?: AutopilotEvent[];
}

export type RunOnceOutcome =
  | (Common & {
      status: "ran";
      candidate: CandidateRecord;
      result: ArticleWorkflowResult;
      /** The run's stored status at the end of the call (`discarded` after the autopilot gave up). */
      runStatus: string;
    })
  | (Common & { status: "nothing_to_do" })
  | (Common & { status: "limit_reached"; reason: LimitReason; detail: string })
  | { status: "locked"; owner: string; expiresAt: string; recovered: string[] };

export interface RunOnceOptions {
  /** Read the research sources first, so new candidates can be picked. */
  collect?: boolean;
}

/** What the dashboard shows of the automatic pipeline. */
export interface SchedulerStatus {
  /** The latest scheduler calls, newest first (from any process sharing the database). */
  recentRuns: SchedulerRunRecord[];
  /** Usage of the last 24 hours, as the daily limits count it. */
  last24h: { runs: number; costUsd: number };
  limits: {
    maxRunsPerDay: number | null;
    maxCostPerDay: number | null;
    allowedWindow: string | null;
    /** False when `allowedWindow` is set and now is outside it. */
    insideWindow: boolean;
  };
  /** The limit that would stop a call now, if any. */
  blockedBy: { reason: LimitReason; detail: string } | null;
  /** Accepted candidates waiting to be picked, best first. */
  acceptedWaiting: number;
  /** Spending of the calendar month (in the schedule's time zone) against its cap. */
  month: { costUsd: number; cap: number | null };
  /** With `OPENBLOG_AUTOPILOT`: its self-protection pause and the posts it took back (ADR-059). */
  autopilot: { pause: AutopilotPause | null; reverted: RevertedPost[] } | null;
  /** The weekly rhythm and the next time an article may be started (null: at the next call). */
  rhythm: {
    postsPerWeek: number | null;
    publishDays: string[] | null;
    publishTime: string | null;
    timezone: string;
    nextSlot: string | null;
  };
}

/** The next unit of work of an automatic pipeline, safe to call from cron. */
export interface SchedulerService {
  runOnce(options?: RunOnceOptions): Promise<RunOnceOutcome>;
  /** Recent calls, today's usage against the limits, and whether a call could run now. */
  status(): SchedulerStatus;
  /** The publishing calendar (ADR-067); null without the SQLite store. */
  calendar(): CalendarView | null;
}

export interface SchedulerServiceOptions {
  config: EnvSchema;
  store: SchedulerStore;
  research: ResearchService;
  /** The editorial profile, kept current before each collection (ADR-060). */
  profile?: ProfileService;
  /** The blog's live posts, read again once a day for internal links (ADR-065). */
  sitePosts?: Pick<SitePostService, "ensure">;
  /**
   * Statistics (ADR-068), refreshed once a day before collecting: Search Console is read, the
   * weights recomputed, and queries with search demand and no article become candidates.
   */
  stats?: Pick<StatsService, "ensure">;
  /** How the autopilot picks the next topic (ADR-062); without it, the best `new` one by score. */
  selector?: TopicSelector;
  /**
   * More pages to ground a candidate's article in, besides the page it was found on (ADR-064):
   * returns up to `count` addresses not in `have`. Absent: only the candidate's page.
   */
  findSources?(topic: string, have: string[], count: number): Promise<string[]>;
  workflow: ArticleGenerationWorkflow;
  memory?: MemoryPort;
  logger: ILogger;
  /** The runs the autopilot looks after; without it `OPENBLOG_AUTOPILOT` has no effect. */
  autopilotStore?: AutopilotStore;
  /** What the autopilot's self-protection needs (ADR-059); without it there is none. */
  guard?: Pick<
    AutopilotGuardOptions,
    "state" | "probes" | "fetcher" | "unpublish" | "verifyDelaysMs" | "sleep"
  >;
  /**
   * The publishing calendar (ADR-067): when active, runs are held when they pass the checks and
   * published on the rhythm's slots, and a new article is written only while the buffer is short.
   */
  calendar?: Pick<PublishingCalendarOptions, "store" | "canSchedule">;
  /** Told when a daily limit stops a run; the notifier decides whether it sends that event. */
  notifier?: Notifier;
  /** The clock for the lock, the limits and the window (tests). */
  clock?: () => Date;
  /** Who holds the lock; defaults to `host:pid:random`, new for every call. */
  owner?: string;
}

/** Whether `now` (local time) is inside `HH:MM-HH:MM`; a window that ends before it starts crosses midnight. */
export function inWindow(window: string, now: Date): boolean {
  const [start, end] = window.split("-").map((part) => {
    const [hours, minutes] = part.split(":").map(Number);
    return hours! * 60 + minutes!;
  }) as [number, number];
  const minute = now.getHours() * 60 + now.getMinutes();
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

export function createSchedulerService(options: SchedulerServiceOptions): SchedulerService {
  const { config, store, research, workflow, memory, logger } = options;
  const clock = options.clock ?? (() => new Date());
  const guard =
    config.OPENBLOG_AUTOPILOT && options.autopilotStore && memory && options.guard
      ? createAutopilotGuard({
          ...options.guard,
          memory,
          logger,
          notifier: options.notifier,
          pauseAfterFailures: config.OPENBLOG_AUTOPILOT_PAUSE_AFTER_FAILURES,
          clock
        })
      : undefined;
  const publishingCalendar =
    options.calendar && memory
      ? createPublishingCalendar({
          ...options.calendar,
          config,
          workflow,
          memory,
          research,
          guard,
          notifier: options.notifier,
          logger,
          clock
        })
      : undefined;
  const calendar =
    publishingCalendar?.active && options.autopilotStore ? publishingCalendar : undefined;
  const autopilot =
    config.OPENBLOG_AUTOPILOT && options.autopilotStore && memory
      ? createAutopilot({
          onSettled: async (workflowId, driven, events) => {
            await guard?.observe(workflowId, driven, events);
            // A held run that passed the checks waits in the calendar for its slot.
            if (calendar?.active && driven.status === "awaiting_approval") {
              const candidateId = options.autopilotStore?.get(workflowId)?.candidateId;
              let candidate: CandidateRecord | null = null;
              try {
                candidate = candidateId ? research.get(candidateId) : null;
              } catch {
                candidate = null;
              }
              const title =
                driven.result && "seoOutput" in driven.result
                  ? (driven.result.seoOutput?.title ?? null)
                  : null;
              calendar.add(workflowId, candidate, title);
            }
          },
          isPaused: guard?.paused,
          workflow,
          store: options.autopilotStore,
          memory,
          research,
          logger,
          maxRevisions: config.OPENBLOG_AUTOPILOT_MAX_REVISIONS,
          clock
        })
      : undefined;

  /**
   * When the next article may be started on the publishing days and time; null without them
   * (any call may start one). Ignores the other limits, which the dashboard shows apart.
   */
  function nextPublishingSlot(now: Date): string | null {
    if (calendar) return calendar.view().slots[0]?.at ?? null;
    const days = config.OPENBLOG_PUBLISH_DAYS;
    const time = config.OPENBLOG_PUBLISH_TIME;
    if (!days && !time) return null;
    const local = zonedClock(now, config.OPENBLOG_TIMEZONE);
    const [hours, minutes] = (time ?? "00:00").split(":").map(Number) as [number, number];
    const slotMinutes = hours * 60 + minutes;
    const order = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
    const today = order.indexOf(local.weekday);
    const ranToday = store.runsStartedSince(local.startOfDay) > 0;
    for (let offset = 0; offset < 14; offset += 1) {
      const weekday = order[(today + offset) % 7]!;
      if (days && !days.includes(weekday as (typeof days)[number])) continue;
      if (offset === 0 && days && ranToday) continue;
      const slot = local.startOfDay.getTime() + offset * DAY_MS + slotMinutes * 60_000;
      // Today after the time: the next call starts it.
      return new Date(offset === 0 ? Math.max(slot, now.getTime()) : slot).toISOString();
    }
    return null;
  }

  /** The first limit that forbids starting a run now, if any. */
  function limitHit(now: Date): { reason: LimitReason; detail: string } | undefined {
    const window = config.OPENBLOG_SCHEDULE_ALLOWED_WINDOW;
    if (window && !inWindow(window, now)) {
      return {
        reason: "outside_window",
        detail: `It is outside OPENBLOG_SCHEDULE_ALLOWED_WINDOW ${window}`
      };
    }
    const local = zonedClock(now, config.OPENBLOG_TIMEZONE);
    // With the calendar the rhythm decides when articles go live, not when they are written.
    const rhythm = calendar ? undefined : limitOfRhythm(now, local);
    if (rhythm) return rhythm;
    if (calendar && !calendar.needsArticle()) {
      return {
        reason: "buffer_full",
        detail: `${config.OPENBLOG_CALENDAR_BUFFER} articles are ready for the calendar's next slots`
      };
    }
    return limitOfCost(now, local);
  }

  /** The weekly rhythm's limits on starting an article (without the calendar). */
  function limitOfRhythm(
    now: Date,
    local: ReturnType<typeof zonedClock>
  ): { reason: LimitReason; detail: string } | undefined {
    const days = config.OPENBLOG_PUBLISH_DAYS;
    if (days && !days.includes(local.weekday as (typeof days)[number])) {
      return {
        reason: "not_publishing_day",
        detail: `Articles are started on ${days.join(", ")}; today is ${local.weekday}`
      };
    }
    const time = config.OPENBLOG_PUBLISH_TIME;
    if (time) {
      const [hours, minutes] = time.split(":").map(Number) as [number, number];
      if (local.minutes < hours * 60 + minutes) {
        return { reason: "before_publish_time", detail: `Articles are started from ${time}` };
      }
    }
    if (days && store.runsStartedSince(local.startOfDay) > 0) {
      return { reason: "already_ran_today", detail: "Today's article was already started" };
    }
    const perWeek = config.OPENBLOG_POSTS_PER_WEEK;
    if (perWeek !== undefined) {
      const started = store.runsStartedSince(new Date(now.getTime() - 7 * DAY_MS));
      if (started >= perWeek) {
        return {
          reason: "max_posts_per_week",
          detail: `${started} articles started in the last 7 days; the rhythm is ${perWeek} a week`
        };
      }
    }
    return undefined;
  }

  /** The monthly and daily cost and run limits. */
  function limitOfCost(
    now: Date,
    local: ReturnType<typeof zonedClock>
  ): { reason: LimitReason; detail: string } | undefined {
    const perMonth = config.OPENBLOG_MAX_COST_PER_MONTH;
    if (perMonth !== undefined) {
      const spent = store.usageSince(local.startOfMonth).costUsd;
      if (spent >= perMonth) {
        return {
          reason: "max_cost_per_month",
          detail: `$${spent.toFixed(4)} spent this month; the limit is $${perMonth}`
        };
      }
    }
    const maxRuns = config.OPENBLOG_SCHEDULE_MAX_RUNS_PER_DAY;
    const maxCost = config.OPENBLOG_SCHEDULE_MAX_COST_PER_DAY;
    if (maxRuns === undefined && maxCost === undefined) {
      return undefined;
    }
    const used = store.usageSince(new Date(now.getTime() - DAY_MS));
    if (maxRuns !== undefined && used.runs >= maxRuns) {
      return {
        reason: "max_runs_per_day",
        detail: `${used.runs} runs in the last 24 hours; the limit is ${maxRuns}`
      };
    }
    if (maxCost !== undefined && used.costUsd >= maxCost) {
      return {
        reason: "max_cost_per_day",
        detail: `$${used.costUsd.toFixed(4)} spent in the last 24 hours; the limit is $${maxCost}`
      };
    }
    return undefined;
  }

  /** Stored after every call, so the dashboard can show the last outcome; never fails the call. */
  function record(
    startedAt: Date,
    outcome: RunOnceOutcome | { status: "failed"; error: unknown }
  ): void {
    const base: SchedulerRunRecord = {
      startedAt: startedAt.toISOString(),
      finishedAt: clock().toISOString(),
      status: outcome.status,
      reason: null,
      detail: null,
      candidateId: null,
      workflowId: null,
      runStatus: null,
      collected: null
    };
    if ("collected" in outcome && outcome.collected) {
      base.collected = { ...outcome.collected };
    }
    const events = "autopilot" in outcome ? (outcome.autopilot ?? []) : [];
    switch (outcome.status) {
      case "ran":
        base.candidateId = outcome.candidate.id;
        base.workflowId = outcome.result.workflowId ?? null;
        base.runStatus = outcome.runStatus;
        break;
      case "limit_reached":
        base.reason = outcome.reason;
        base.detail = outcome.detail;
        break;
      case "locked":
        base.detail = `Held by ${outcome.owner} until ${outcome.expiresAt}`;
        break;
      case "failed":
        base.reason = "error";
        base.detail =
          outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
        break;
    }
    if (events.length > 0 && base.detail === null) {
      base.detail = events
        .map((event) => `autopilot ${event.action.replace(/_/g, " ")}: ${event.detail}`)
        .join("; ");
    }
    try {
      store.recordRun(base);
    } catch (error) {
      logger.warn("Scheduler outcome could not be stored", {
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  return {
    calendar: () => publishingCalendar?.view() ?? null,

    status(): SchedulerStatus {
      const now = clock();
      const used = store.usageSince(new Date(now.getTime() - DAY_MS));
      const window = config.OPENBLOG_SCHEDULE_ALLOWED_WINDOW ?? null;
      const blocked = limitHit(now);
      return {
        recentRuns: store.recentRuns(10),
        last24h: used,
        limits: {
          maxRunsPerDay: config.OPENBLOG_SCHEDULE_MAX_RUNS_PER_DAY ?? null,
          maxCostPerDay: config.OPENBLOG_SCHEDULE_MAX_COST_PER_DAY ?? null,
          allowedWindow: window,
          insideWindow: window ? inWindow(window, now) : true
        },
        blockedBy: blocked ?? null,
        autopilot: guard ? guard.status() : null,
        acceptedWaiting: research.list({ status: "accepted", limit: 500 }).length,
        month: {
          costUsd: store.usageSince(zonedClock(now, config.OPENBLOG_TIMEZONE).startOfMonth).costUsd,
          cap: config.OPENBLOG_MAX_COST_PER_MONTH ?? null
        },
        rhythm: {
          postsPerWeek: config.OPENBLOG_POSTS_PER_WEEK ?? null,
          publishDays: config.OPENBLOG_PUBLISH_DAYS ?? null,
          publishTime: config.OPENBLOG_PUBLISH_TIME ?? null,
          timezone: config.OPENBLOG_TIMEZONE ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
          nextSlot: nextPublishingSlot(now)
        }
      };
    },

    async runOnce(options = {}) {
      const startedAt = clock();
      try {
        const outcome = await runOnce(options);
        record(startedAt, outcome);
        return outcome;
      } catch (error) {
        record(startedAt, { status: "failed", error });
        throw error;
      }
    }
  };

  /**
   * The best accepted candidate. With the autopilot and none accepted, it chooses one itself: with
   * the selector, by judgment and variety (ADR-062), else the best `new` one by score (ADR-058).
   */
  async function nextCandidate(events: AutopilotEvent[]): Promise<CandidateRecord | undefined> {
    const [accepted] = research.list({ status: "accepted", limit: 1 });
    if (accepted || !autopilot) return accepted;
    if (options.selector) {
      const selection = await options.selector.select(AUTOPILOT_ACTOR);
      for (const { candidate, reason } of selection.dropped) {
        events.push({
          action: "skipped",
          candidateId: candidate.id,
          detail: `${candidate.title}: ${reason}`
        });
      }
      if (selection.chosen) {
        events.push({
          action: "accepted",
          candidateId: selection.chosen.id,
          detail: `${selection.chosen.title}: ${selection.chosen.decisionNote ?? ""}`
        });
      }
      return selection.chosen;
    }
    const [best] = research.list({ status: "new", limit: 1 });
    if (!best) return undefined;
    const chosen = research.accept(best.id, {
      by: AUTOPILOT_ACTOR,
      useEnrichment: Boolean(best.enrichment)
    });
    events.push({
      action: "accepted",
      candidateId: chosen.id,
      detail: `${chosen.title} (score ${chosen.score})`
    });
    return chosen;
  }

  async function runOnce({ collect = false }: RunOnceOptions): Promise<RunOnceOutcome> {
    // Unique per call, so two calls in one process exclude each other like two processes do.
    const owner = options.owner ?? `${os.hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
    const ttlMs = config.OPENBLOG_SCHEDULE_LOCK_TTL_MINUTES * 60_000;
    const lock = store.acquireLock(LOCK_NAME, owner, ttlMs, clock());
    if (!lock.acquired) {
      logger.warn("Scheduler is locked by another process", {
        owner: lock.owner,
        expiresAt: lock.expiresAt
      });
      return { status: "locked", owner: lock.owner, expiresAt: lock.expiresAt, recovered: [] };
    }

    try {
      const recovered =
        (await memory?.recoverStaleRuns?.(config.OPENBLOG_RUN_STALE_AFTER_MINUTES, clock())) ?? [];
      if (recovered.length > 0) {
        logger.info("Recovered stale runs", { count: recovered.length, workflowIds: recovered });
      }
      // Rebuilt when the subjects changed or it expired; a failure keeps the old one (never throws).
      const profile = await options.profile?.ensure();
      // Once a day: the blog's posts that new articles may link to (never throws).
      await options.sitePosts?.ensure();
      // Once a day: what the statistics say, and the searches the blog has no article for.
      const learned = await options.stats?.ensure();
      if (learned && learned.demand.length > 0) await research.addSearchDemand(learned.demand);
      const collected = collect ? (await research.collect()).counts : undefined;
      const common: Common = { recovered, ...(collected ? { collected } : {}) };

      const events: AutopilotEvent[] = [];
      if (autopilot) common.autopilot = events;

      // Paused by its self-protection: probe, and do nothing else until the probe succeeds.
      const paused = await guard?.checkPause();
      // Ready articles go live on their slots even while the AI service is down (ADR-067).
      await calendar?.tick(events);
      if (paused) {
        const detail = `The autopilot paused itself (${paused.reason}): ${paused.detail}`;
        logger.info("Autopilot paused", { reason: paused.reason });
        return { ...common, status: "limit_reached", reason: "autopilot_paused", detail };
      }

      const limit = limitHit(clock());
      // The rhythm paces new articles only; the autopilot still finishes what it started.
      if (autopilot && (!limit || RHYTHM_LIMITS.includes(limit.reason))) {
        await autopilot.sweep(events);
      }
      if (limit) {
        logger.info("Scheduler limit reached", limit);
        if (guard && limit.reason === "max_cost_per_month") {
          // Unattended: the cap is the user's to raise, told once a month, not at every call.
          await guard.capReached(
            limit.detail,
            zonedClock(clock(), config.OPENBLOG_TIMEZONE).startOfMonth
          );
        } else if (!autopilot && !ROUTINE_LIMITS.includes(limit.reason)) {
          // Waiting for the window or the next publishing day is the normal state, not news.
          await options.notifier
            ?.notify({
              event: "schedule_limit_reached",
              status: "limit_reached",
              errorCode: limit.reason,
              errorMessage: limit.detail
            })
            .catch(() => undefined);
        }
        return { ...common, status: "limit_reached", ...limit };
      }
      // A failed run waiting for its resume (an outage, most likely) holds new articles back, so an
      // outage does not burn one candidate per call.
      const waiting = options.autopilotStore
        ?.pending()
        .find((run) => run.status !== "needs_review");
      if (autopilot && waiting) {
        const detail = `Run ${waiting.workflowId} failed and is resumed${waiting.nextRetryAt ? ` from ${waiting.nextRetryAt}` : " at the next call"}`;
        logger.info("Autopilot waits for a failed run", { workflowId: waiting.workflowId });
        return { ...common, status: "limit_reached", reason: "waiting_for_retry", detail };
      }

      // The sweep may just have readied an article: the buffer is counted again.
      if (calendar && !calendar.needsArticle()) {
        const detail = `${config.OPENBLOG_CALENDAR_BUFFER} articles are ready for the calendar's next slots`;
        return { ...common, status: "limit_reached", reason: "buffer_full", detail };
      }

      let last: Extract<RunOnceOutcome, { status: "ran" }> | undefined;
      const tries = autopilot ? AUTOPILOT_CANDIDATES_PER_CALL : 1;
      for (let attempt = 0; attempt < tries; attempt += 1) {
        const candidate = await nextCandidate(events);
        if (!candidate) break;

        // The page the candidate was found on grounds the article unless the brief names others;
        // with automatic sources a few more pages on the topic join it (ADR-064).
        const named = candidate.brief?.sources as string[] | undefined;
        const found =
          !named && options.findSources
            ? await options.findSources(candidate.title, [candidate.url], AUTO_SOURCES_PER_ARTICLE)
            : [];
        const brief = articleBriefSchema.safeParse({
          // The profile's audience and tone when the settings name none (ADR-060).
          ...(profile && !config.OPENBLOG_AUDIENCE ? { audience: profile.profile.audience } : {}),
          ...(profile && !config.OPENBLOG_TONE ? { tone: profile.profile.tone } : {}),
          ...candidate.brief,
          topic: candidate.title,
          sources: named ?? [candidate.url, ...found].slice(0, MAX_BRIEF_SOURCES)
        });
        if (!brief.success) {
          const detail = `The stored brief of candidate ${candidate.id} is invalid: ${formatBriefIssues(brief.error)}`;
          if (!autopilot) throw new Error(detail);
          research.drop(candidate.id, { by: AUTOPILOT_ACTOR, reason: detail });
          continue;
        }

        // Registered and marked first: a crash during the run leaves a resumable run, never a
        // candidate that would be picked again.
        // With the calendar the article waits for its slot instead of going live (ADR-067).
        const pending = await workflow.begin(calendar ? { ...brief.data, hold: true } : brief.data);
        if (pending.workflowId) {
          research.markUsed(candidate.id, pending.workflowId);
        }
        logger.info("Scheduler started a run", {
          candidateId: candidate.id,
          score: candidate.score,
          workflowId: pending.workflowId
        });
        if (!autopilot || !pending.workflowId) {
          const result = await pending.execute();
          return { ...common, status: "ran", candidate, result, runStatus: result.status };
        }

        options.autopilotStore!.register(pending.workflowId, candidate.id, clock());
        const driven = await autopilot.drive(pending.workflowId, () => pending.execute(), events);
        if (!driven.result) {
          // The provider or the store failed: the run is failed and resumed later; the call fails.
          throw driven.error;
        }
        last = {
          ...common,
          status: "ran",
          candidate,
          result: driven.result,
          runStatus: driven.status
        };
        // A discarded run or a duplicate published nothing: the next candidate takes the slot,
        // unless the self-protection just paused the autopilot.
        if (guard?.paused()) break;
        if (driven.status !== "discarded" && driven.status !== "duplicate") break;
      }
      if (last) return last;
      logger.info("Nothing accepted to generate");
      return { ...common, status: "nothing_to_do" };
    } finally {
      store.releaseLock(LOCK_NAME, owner);
    }
  }
}
