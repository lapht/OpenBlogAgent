import type { MemoryPort } from "@openblog/graph";
import type { ILogger } from "@openblog/logger";
import type { Notifier } from "@openblog/notify";
import type { ContentFetcher } from "@openblog/research";
import type { ServerStateStore } from "@openblog/storage";

import { AUTOPILOT_ACTOR, type AutopilotEvent, type DriveResult } from "./autopilot";

const DAY_MS = 86_400_000;
const STATE_KEY = "autopilot.guard";
/** A run costing more than this many times the recent average pauses the autopilot. */
export const COST_SPIKE_FACTOR = 2;
/** Costs of the latest articles kept for the moving average, and how many it needs. */
const COST_SAMPLES = 5;
const MIN_COST_SAMPLES = 3;
/** A cost spike is not fixed by a probe: the autopilot waits a day before probing. */
const COST_SPIKE_PAUSE_MS = DAY_MS;
/** Reverted posts listed on the status page. */
const KEPT_REVERTS = 10;

export type AnomalyReason =
  | "consecutive_failures"
  | "provider_unavailable"
  | "provider_auth"
  | "publisher_refused"
  | "cost_spike";

export interface Anomaly {
  reason: AnomalyReason;
  detail: string;
  /** Only the user can fix it (a key, a password): they are notified once. */
  needsUser: boolean;
}

/** Why the autopilot paused itself, and what its probes found since (ADR-059). */
export interface AutopilotPause extends Anomaly {
  since: string;
  /** No probe before this time (a cost spike); null: probe at every call. */
  probeAfter: string | null;
  notified: boolean;
  lastProbeAt: string | null;
  lastProbeError: string | null;
}

/** A post the post-publish check took back to draft. */
export interface RevertedPost {
  workflowId: string;
  title: string | null;
  url: string;
  at: string;
  detail: string;
}

interface GuardState {
  pause: AutopilotPause | null;
  consecutiveFailures: number;
  /** Costs (USD) of the latest articles that went through, newest last. */
  recentCosts: number[];
  /** Start of the month whose cap was already notified. */
  capNotifiedFor: string | null;
  reverted: RevertedPost[];
}

const EMPTY: GuardState = {
  pause: null,
  consecutiveFailures: 0,
  recentCosts: [],
  capNotifiedFor: null,
  reverted: []
};

/** The provider error behind a failure, following `cause` (steps wrap what they throw). */
function providerErrorOf(error: unknown): { kind: string; message: string } | undefined {
  for (let current = error, depth = 0; current && depth < 5; depth += 1) {
    const candidate = current as {
      name?: string;
      kind?: unknown;
      message?: string;
      cause?: unknown;
    };
    if (candidate.name === "ProviderError" && typeof candidate.kind === "string") {
      return { kind: candidate.kind, message: candidate.message ?? "" };
    }
    current = candidate.cause;
  }
  return undefined;
}

const PUBLISHER_REFUSALS = ["auth_failed", "forbidden"];

/** What a settled run says about the autopilot's health (pure, ADR-059). */
export function detectAnomaly(input: {
  status: string;
  error?: unknown;
  failure?: { step: string; code: string; message: string };
  costUsd: number;
  recentCosts: readonly number[];
  consecutiveFailures: number;
  pauseAfterFailures: number;
}): Anomaly | null {
  const provider = providerErrorOf(input.error);
  if (provider?.kind === "auth") {
    return {
      reason: "provider_auth",
      detail: `The AI service refused the key: ${provider.message}`,
      needsUser: true
    };
  }
  if (provider && ["server", "network", "timeout", "rate_limited"].includes(provider.kind)) {
    return {
      reason: "provider_unavailable",
      detail: `The AI service is unavailable: ${provider.message}`,
      needsUser: false
    };
  }
  if (input.failure?.step === "publisher" && PUBLISHER_REFUSALS.includes(input.failure.code)) {
    return {
      reason: "publisher_refused",
      detail: `The blog refused the credentials: ${input.failure.message}`,
      needsUser: true
    };
  }
  const failed = Boolean(input.error) || ["failed", "interrupted"].includes(input.status);
  if (failed && input.consecutiveFailures + 1 >= input.pauseAfterFailures) {
    return {
      reason: "consecutive_failures",
      detail: `${input.consecutiveFailures + 1} runs failed in a row`,
      needsUser: false
    };
  }
  if (!failed && input.costUsd > 0 && input.recentCosts.length >= MIN_COST_SAMPLES) {
    const average =
      input.recentCosts.reduce((sum, cost) => sum + cost, 0) / input.recentCosts.length;
    if (average > 0 && input.costUsd > COST_SPIKE_FACTOR * average) {
      return {
        reason: "cost_spike",
        detail: `An article cost $${input.costUsd.toFixed(4)}, over ${COST_SPIKE_FACTOR}x the recent average of $${average.toFixed(4)}`,
        needsUser: false
      };
    }
  }
  return null;
}

/** Folds HTML into comparable text: tags dropped, common entities decoded, spaces collapsed. */
function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&(apos|#39);/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export interface AutopilotGuardOptions {
  state: ServerStateStore;
  memory: MemoryPort;
  logger: ILogger;
  pauseAfterFailures: number;
  clock: () => Date;
  /** Health checks that end a pause: one tiny prompt, and the blog's read-only connection test. */
  probes: { provider(): Promise<unknown>; publisher?(): Promise<unknown> };
  notifier?: Notifier;
  /** Reads the published page (the safe fetcher). Without it the post-publish check is skipped. */
  fetcher?: ContentFetcher;
  /** Sets a live post back to draft. Without it a failed check only marks the run. */
  unpublish?(slug: string): Promise<{ detail: string }>;
  /** Waits between the attempts of the post-publish check (the page may take a moment). */
  verifyDelaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
}

export interface AutopilotGuard {
  /** The pause in force, if any, and the posts taken back to draft. */
  status(): { pause: AutopilotPause | null; reverted: RevertedPost[] };
  paused(): boolean;
  /**
   * The post-publish check of a post that went live outside a run (the calendar, ADR-067): true
   * when it was taken back to draft. Never throws.
   */
  verifyPost(
    workflowId: string,
    post: { link: string; title: string | null; slug: string },
    events: AutopilotEvent[]
  ): Promise<boolean>;
  /** A publish outside a run failed: a refusal of the credentials pauses the autopilot. */
  publishFailed(
    failure: { code: string; message: string },
    events: AutopilotEvent[]
  ): Promise<void>;
  /** Probes when paused and due; returns the pause still in force, or null once healthy. */
  checkPause(): Promise<AutopilotPause | null>;
  /** Checks a settled run: post-publish verification, then anomalies. Never throws. */
  observe(workflowId: string, driven: DriveResult, events: AutopilotEvent[]): Promise<void>;
  /** The monthly cap stopped the autopilot: the user is told once per month. */
  capReached(detail: string, monthStart: Date): Promise<void>;
}

export function createAutopilotGuard(options: AutopilotGuardOptions): AutopilotGuard {
  const { state, memory, logger, clock } = options;
  const sleep = options.sleep ?? ((ms: number) => new Promise((done) => setTimeout(done, ms)));
  const delays = options.verifyDelaysMs ?? [0, 10_000, 30_000];

  const load = (): GuardState => ({ ...EMPTY, ...(state.get<GuardState>(STATE_KEY) ?? {}) });
  const save = (next: GuardState): void => state.set(STATE_KEY, next, clock());

  async function notify(detail: string, errorCode: string): Promise<void> {
    await options.notifier
      ?.notify({ event: "autopilot_attention", status: "paused", errorCode, errorMessage: detail })
      .catch(() => undefined);
  }

  async function pause(anomaly: Anomaly, events: AutopilotEvent[]): Promise<void> {
    const current = load();
    const now = clock();
    current.pause = {
      ...anomaly,
      since: now.toISOString(),
      probeAfter:
        anomaly.reason === "cost_spike"
          ? new Date(now.getTime() + COST_SPIKE_PAUSE_MS).toISOString()
          : null,
      notified: false,
      lastProbeAt: null,
      lastProbeError: null
    };
    save(current);
    events.push({ action: "paused", detail: `${anomaly.reason}: ${anomaly.detail}` });
    logger.warn("Autopilot paused itself", { reason: anomaly.reason, detail: anomaly.detail });
    if (anomaly.needsUser) {
      await notify(anomaly.detail, anomaly.reason);
      save({ ...load(), pause: { ...current.pause, notified: true } });
    }
  }

  /** A problem with the published page, or null when it answers with the title. */
  async function checkPage(url: string, title: string | null): Promise<string | null> {
    let problem = "not checked";
    for (const delay of delays) {
      if (delay > 0) await sleep(delay);
      try {
        const page = await options.fetcher!.fetch({ url });
        if (page.status !== 200) {
          problem = `The page answered ${page.status}`;
        } else if (title && !plainText(page.body).includes(plainText(title))) {
          problem = "The page does not show the article's title";
        } else {
          return null;
        }
      } catch (error) {
        problem = `The page could not be read: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    return problem;
  }

  /** The post-publish check; true when the post was taken back. */
  async function verifyPublished(
    workflowId: string,
    driven: DriveResult,
    events: AutopilotEvent[]
  ): Promise<boolean> {
    const result = driven.result;
    if (result?.status !== "published") return false;
    const link = result.publishResult.metadata?.link;
    if (typeof link !== "string") return false; // Markdown files have no page to check.
    return checkPost(
      workflowId,
      { link, title: result.seoOutput.title ?? null, slug: result.seoOutput.slug },
      events
    );
  }

  /** Fetches a live post and takes it back when it is broken; true when it was taken back. */
  async function checkPost(
    workflowId: string,
    post: { link: string; title: string | null; slug: string },
    events: AutopilotEvent[]
  ): Promise<boolean> {
    if (!options.fetcher) return false;
    const { link, title } = post;
    const problem = await checkPage(link, title);
    if (!problem) return false;

    let detail = `${problem}; `;
    try {
      detail += (await options.unpublish?.(post.slug))?.detail ?? "left as it is";
    } catch (error) {
      detail += `setting it back to draft failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    await memory.revertPublication?.({ workflowId, actor: AUTOPILOT_ACTOR, note: detail });
    const current = load();
    current.reverted = [
      { workflowId, title, url: link, at: clock().toISOString(), detail },
      ...current.reverted
    ].slice(0, KEPT_REVERTS);
    save(current);
    events.push({ action: "unpublished", workflowId, detail });
    logger.warn("Published post failed the check and was set back to draft", {
      workflowId,
      detail
    });
    return true;
  }

  return {
    status() {
      const current = load();
      return { pause: current.pause, reverted: current.reverted };
    },

    paused: () => load().pause !== null,

    async verifyPost(workflowId, post, events) {
      try {
        return await checkPost(workflowId, post, events);
      } catch (error) {
        logger.error("Autopilot could not check a post", {
          workflowId,
          error: error instanceof Error ? error.message : String(error)
        });
        return false;
      }
    },

    async publishFailed(failure, events) {
      if (!PUBLISHER_REFUSALS.includes(failure.code)) return;
      await pause(
        {
          reason: "publisher_refused",
          detail: `The blog refused the credentials: ${failure.message}`,
          needsUser: true
        },
        events
      );
    },

    async checkPause() {
      const current = load();
      const paused = current.pause;
      if (!paused) return null;
      const now = clock();
      if (paused.probeAfter && now.getTime() < new Date(paused.probeAfter).getTime()) {
        return paused;
      }
      try {
        if (paused.reason !== "publisher_refused") await options.probes.provider();
        if (paused.reason === "publisher_refused" || paused.reason === "consecutive_failures") {
          await options.probes.publisher?.();
        }
      } catch (error) {
        const next = {
          ...paused,
          lastProbeAt: now.toISOString(),
          lastProbeError: error instanceof Error ? error.message : String(error)
        };
        save({ ...current, pause: next });
        logger.info("Autopilot still paused: the probe failed", {
          reason: paused.reason,
          error: next.lastProbeError
        });
        return next;
      }
      save({ ...current, pause: null, consecutiveFailures: 0 });
      logger.info("Autopilot resumed by itself: the probe succeeded", { reason: paused.reason });
      return null;
    },

    async observe(workflowId, driven, events) {
      try {
        const reverted = await verifyPublished(workflowId, driven, events);
        const costUsd = (await memory.getRunDetails?.(workflowId))?.costUsd ?? 0;
        const current = load();
        const failure =
          driven.result && "failure" in driven.result ? driven.result.failure : undefined;
        const anomaly = detectAnomaly({
          status: reverted ? "failed" : driven.status,
          error: driven.error,
          failure: failure ?? undefined,
          costUsd,
          recentCosts: current.recentCosts,
          consecutiveFailures: current.consecutiveFailures,
          pauseAfterFailures: options.pauseAfterFailures
        });
        const failed =
          reverted || Boolean(driven.error) || ["failed", "interrupted"].includes(driven.status);
        if (failed) {
          current.consecutiveFailures += 1;
        } else if (["published", "awaiting_approval"].includes(driven.status)) {
          current.consecutiveFailures = 0;
          if (costUsd > 0) {
            current.recentCosts = [...current.recentCosts, costUsd].slice(-COST_SAMPLES);
          }
        }
        save(current);
        if (anomaly) await pause(anomaly, events);
      } catch (error) {
        logger.error("Autopilot could not check a run", {
          workflowId,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    },

    async capReached(detail, monthStart) {
      const current = load();
      const month = monthStart.toISOString();
      if (current.capNotifiedFor === month) return;
      save({ ...current, capNotifiedFor: month });
      await notify(`This month's budget is used up: ${detail}`, "max_cost_per_month");
    }
  };
}
