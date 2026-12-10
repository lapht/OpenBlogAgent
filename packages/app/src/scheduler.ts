import { randomUUID } from "node:crypto";
import os from "node:os";

import type { EnvSchema } from "@openblog/config";
import type { ArticleGenerationWorkflow, ArticleWorkflowResult, MemoryPort } from "@openblog/graph";
import type { ILogger } from "@openblog/logger";
import type { Notifier } from "@openblog/notify";
import type { CandidateRecord, SchedulerRunRecord, SchedulerStore } from "@openblog/storage";
import { articleBriefSchema, formatBriefIssues } from "@openblog/types";

import type { CollectOutcome, ResearchService } from "./research";

const LOCK_NAME = "schedule-run-once";
const DAY_MS = 86_400_000;

export type LimitReason = "outside_window" | "max_runs_per_day" | "max_cost_per_day";

interface Common {
  /** Runs found abandoned by a dead process and marked `interrupted`. */
  recovered: string[];
  /** Present when `collect` was asked for. */
  collected?: CollectOutcome["counts"];
}

export type RunOnceOutcome =
  | (Common & { status: "ran"; candidate: CandidateRecord; result: ArticleWorkflowResult })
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
}

/** The next unit of work of an automatic pipeline, safe to call from cron. */
export interface SchedulerService {
  runOnce(options?: RunOnceOptions): Promise<RunOnceOutcome>;
  /** Recent calls, today's usage against the limits, and whether a call could run now. */
  status(): SchedulerStatus;
}

export interface SchedulerServiceOptions {
  config: EnvSchema;
  store: SchedulerStore;
  research: ResearchService;
  workflow: ArticleGenerationWorkflow;
  memory?: MemoryPort;
  logger: ILogger;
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

  /** The first limit that forbids starting a run now, if any. */
  function limitHit(now: Date): { reason: LimitReason; detail: string } | undefined {
    const window = config.OPENBLOG_SCHEDULE_ALLOWED_WINDOW;
    if (window && !inWindow(window, now)) {
      return {
        reason: "outside_window",
        detail: `It is outside OPENBLOG_SCHEDULE_ALLOWED_WINDOW ${window}`
      };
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
    switch (outcome.status) {
      case "ran":
        base.candidateId = outcome.candidate.id;
        base.workflowId = outcome.result.workflowId ?? null;
        base.runStatus = outcome.result.status;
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
    try {
      store.recordRun(base);
    } catch (error) {
      logger.warn("Scheduler outcome could not be stored", {
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  return {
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
        acceptedWaiting: research.list({ status: "accepted", limit: 500 }).length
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
      const collected = collect ? (await research.collect()).counts : undefined;
      const common: Common = { recovered, ...(collected ? { collected } : {}) };

      const limit = limitHit(clock());
      if (limit) {
        logger.info("Scheduler limit reached", limit);
        // Being outside the window is the normal state of a night schedule, not news.
        if (limit.reason !== "outside_window") {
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

      const [candidate] = research.list({ status: "accepted", limit: 1 });
      if (!candidate) {
        logger.info("Nothing accepted to generate");
        return { ...common, status: "nothing_to_do" };
      }

      const brief = articleBriefSchema.safeParse({
        ...candidate.brief,
        topic: candidate.title,
        // The page the candidate was found on grounds the article unless the brief names others.
        sources: (candidate.brief?.sources as string[] | undefined) ?? [candidate.url]
      });
      if (!brief.success) {
        throw new Error(
          `The stored brief of candidate ${candidate.id} is invalid: ${formatBriefIssues(brief.error)}`
        );
      }

      // Registered and marked first: a crash during the run leaves a resumable run, never a
      // candidate that would be picked again.
      const pending = await workflow.begin(brief.data);
      if (pending.workflowId) {
        research.markUsed(candidate.id, pending.workflowId);
      }
      logger.info("Scheduler started a run", {
        candidateId: candidate.id,
        score: candidate.score,
        workflowId: pending.workflowId
      });
      const result = await pending.execute();
      return { ...common, status: "ran", candidate, result };
    } finally {
      store.releaseLock(LOCK_NAME, owner);
    }
  }
}
