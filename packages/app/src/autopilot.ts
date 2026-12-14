import type { ArticleGenerationWorkflow, ArticleWorkflowResult, MemoryPort } from "@openblog/graph";
import type { ILogger } from "@openblog/logger";
import type { AutopilotStore, PendingAutopilotRun } from "@openblog/storage";

import type { ResearchService } from "./research";

/** Who the autopilot's decisions are recorded as (ADR-058). */
export const AUTOPILOT_ACTOR = "autopilot";
/** Automatic resumes of a failed or interrupted run before it is discarded. */
export const AUTOPILOT_MAX_RESUMES = 3;
/** Wait before the first automatic resume; each later one waits twice as long. */
export const AUTOPILOT_RETRY_BASE_MS = 3_600_000;

/** How long a failed run waits before its next automatic resume: 1 h, 2 h, 4 h... */
export function retryDelayMs(resumeAttempts: number): number {
  return AUTOPILOT_RETRY_BASE_MS * 2 ** resumeAttempts;
}

export type AutopilotAction =
  | { kind: "revise" }
  | { kind: "resume" }
  | { kind: "wait"; until: string }
  | { kind: "discard"; reason: string };

/** What the autopilot does next with a run that did not publish (pure, ADR-058). */
export function nextAutopilotAction(
  run: Pick<
    PendingAutopilotRun,
    "status" | "revisions" | "resumeAttempts" | "nextRetryAt" | "errorMessage"
  >,
  now: Date,
  maxRevisions: number
): AutopilotAction {
  if (run.status === "needs_review") {
    return run.revisions < maxRevisions
      ? { kind: "revise" }
      : {
          kind: "discard",
          reason:
            maxRevisions === 0
              ? "The article failed the checks and automatic revisions are off"
              : `The article still failed the checks after ${run.revisions} automatic revision${run.revisions === 1 ? "" : "s"}`
        };
  }
  if (run.resumeAttempts >= AUTOPILOT_MAX_RESUMES) {
    return {
      kind: "discard",
      reason: `The run still failed after ${run.resumeAttempts} automatic resumes${run.errorMessage ? `: ${run.errorMessage}` : ""}`
    };
  }
  if (run.nextRetryAt && now.getTime() < new Date(run.nextRetryAt).getTime()) {
    return { kind: "wait", until: run.nextRetryAt };
  }
  return { kind: "resume" };
}

/** One thing the autopilot did during a scheduler call; also kept as a decision on the run. */
export interface AutopilotEvent {
  action:
    | "accepted"
    | "skipped"
    | "revised"
    | "resumed"
    | "retry_scheduled"
    | "discarded"
    | "paused"
    | "unpublished"
    | "scheduled"
    | "published";
  workflowId?: string;
  candidateId?: string;
  detail: string;
}

/** Where a run the autopilot drove ended, as stored. */
export interface DriveResult {
  /** The stored status: `published`, `awaiting_approval`, `duplicate`, `discarded`, `failed`... */
  status: string;
  /** The last execution's result; absent when it threw. */
  result?: ArticleWorkflowResult;
  /** What the last execution threw, if it did. */
  error?: unknown;
}

export interface AutopilotOptions {
  workflow: ArticleGenerationWorkflow;
  store: AutopilotStore;
  memory: MemoryPort;
  research: ResearchService;
  logger: ILogger;
  maxRevisions: number;
  clock: () => Date;
  /** Told where every driven run ended (the self-protection checks, ADR-059). */
  onSettled?(workflowId: string, driven: DriveResult, events: AutopilotEvent[]): Promise<void>;
  /** True while the autopilot paused itself: the sweep then does nothing. */
  isPaused?(): boolean;
}

export interface Autopilot {
  /**
   * Executes a registered run and settles it: an article that fails the checks is revised with
   * the violations as feedback until `maxRevisions`, then discarded; a failed run gets its next
   * resume scheduled, or is discarded after `AUTOPILOT_MAX_RESUMES`.
   */
  drive(
    workflowId: string,
    execute: () => Promise<ArticleWorkflowResult>,
    events: AutopilotEvent[]
  ): Promise<DriveResult>;
  /**
   * Looks after the runs left from earlier calls: discards the hopeless ones and revises or
   * resumes at most one that is due. Never throws.
   */
  sweep(events: AutopilotEvent[]): Promise<void>;
}

export function createAutopilot(options: AutopilotOptions): Autopilot {
  const { workflow, store, memory, research, logger, clock } = options;

  /** The gate violations (or the editorial review) as feedback the writer can act on. */
  async function feedbackFor(workflowId: string): Promise<string> {
    const view = await memory.getRunArticle?.(workflowId);
    const problems = (view?.quality?.violations ?? []).map((item) => `- ${item.message}`);
    if (problems.length === 0) {
      const review = (await memory.getRunDetails?.(workflowId))?.review;
      if (review) {
        problems.push(`- The editorial review scored it ${review.overall}/10: ${review.rationale}`);
      }
    }
    return [
      "The article did not pass the automatic checks. Rewrite it so that it fixes these problems, keeping what works:",
      ...(problems.length > 0 ? problems : ["- It was parked for review without a stated reason."])
    ].join("\n");
  }

  async function discard(
    workflowId: string,
    reason: string,
    events: AutopilotEvent[]
  ): Promise<void> {
    await workflow.discard(workflowId, { discardedBy: AUTOPILOT_ACTOR, reason });
    const candidateId = store.get(workflowId)?.candidateId;
    if (candidateId) {
      try {
        research.retire(candidateId, { by: AUTOPILOT_ACTOR, reason: `Run discarded: ${reason}` });
      } catch (error) {
        // Someone acted on the candidate meanwhile: the run's discard is what matters.
        logger.warn("Candidate of a discarded run could not be retired", {
          candidateId,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
    events.push({
      action: "discarded",
      workflowId,
      ...(candidateId ? { candidateId } : {}),
      detail: reason
    });
  }

  async function revise(workflowId: string, events: AutopilotEvent[]) {
    store.countRevision(workflowId);
    const feedback = await feedbackFor(workflowId);
    const pending = await workflow.revise(workflowId, {
      revisedBy: AUTOPILOT_ACTOR,
      feedback
    });
    const revisions = store.get(workflowId)?.revisions ?? 0;
    events.push({ action: "revised", workflowId, detail: `Automatic revision ${revisions}` });
    return () => pending.execute();
  }

  async function drive(
    workflowId: string,
    execute: () => Promise<ArticleWorkflowResult>,
    events: AutopilotEvent[]
  ): Promise<DriveResult> {
    const driven = await settle(workflowId, execute, events);
    await options.onSettled?.(workflowId, driven, events);
    return driven;
  }

  async function settle(
    workflowId: string,
    execute: () => Promise<ArticleWorkflowResult>,
    events: AutopilotEvent[]
  ): Promise<DriveResult> {
    let next = execute;
    for (;;) {
      let result: ArticleWorkflowResult | undefined;
      let error: unknown;
      try {
        result = await next();
      } catch (thrown) {
        error = thrown;
      }
      const stored = await memory.loadWorkflow(workflowId);
      const status = stored?.status ?? (error ? "failed" : (result?.status ?? "failed"));
      const entry = store.get(workflowId);
      if (!entry || !["needs_review", "failed", "interrupted"].includes(status)) {
        return { status, result, error };
      }
      const action = nextAutopilotAction(
        {
          ...entry,
          status: status as PendingAutopilotRun["status"],
          // A fresh failure is not due yet: it waits for its backoff.
          nextRetryAt: null,
          errorMessage: error instanceof Error ? error.message : (result?.failure?.message ?? null)
        },
        clock(),
        options.maxRevisions
      );
      if (action.kind === "revise") {
        next = await revise(workflowId, events);
        continue;
      }
      if (action.kind === "discard") {
        await discard(workflowId, action.reason, events);
        return { status: "discarded", result, error };
      }
      const at = new Date(clock().getTime() + retryDelayMs(entry.resumeAttempts));
      store.scheduleRetry(workflowId, at);
      events.push({
        action: "retry_scheduled",
        workflowId,
        detail: `Resumed automatically from ${at.toISOString()}`
      });
      logger.warn("Autopilot run failed; resume scheduled", { workflowId, at: at.toISOString() });
      return { status, result, error };
    }
  }

  return {
    drive,

    async sweep(events) {
      let worked = false;
      for (const run of store.pending()) {
        if (options.isPaused?.()) return;
        try {
          const action = nextAutopilotAction(run, clock(), options.maxRevisions);
          if (action.kind === "discard") {
            await discard(run.workflowId, action.reason, events);
            continue;
          }
          // One revision or resume per call: each is a full run of the writer and the checks.
          if (action.kind === "wait" || worked) continue;
          worked = true;
          if (action.kind === "revise") {
            await drive(run.workflowId, await revise(run.workflowId, events), events);
          } else {
            store.countResume(run.workflowId);
            const attempt = run.resumeAttempts + 1;
            const note = `Automatic resume ${attempt} of ${AUTOPILOT_MAX_RESUMES}${run.errorMessage ? ` after: ${run.errorMessage}` : ""}`;
            await memory.recordResume?.({
              workflowId: run.workflowId,
              actor: AUTOPILOT_ACTOR,
              note
            });
            events.push({ action: "resumed", workflowId: run.workflowId, detail: note });
            await drive(run.workflowId, () => workflow.resume(run.workflowId), events);
          }
        } catch (error) {
          logger.error("Autopilot could not handle a run", {
            workflowId: run.workflowId,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      }
    }
  };
}
