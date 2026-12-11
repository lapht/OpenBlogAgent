import { randomUUID } from "node:crypto";

import {
  articlesPerMonth,
  createTextProviders,
  fetchOpenRouterPrices,
  resolvePresets,
  type Application,
  type TrialResult
} from "@openblog/app";
import type { FastifyInstance } from "fastify";

import { ApiError } from "../errors";
import { createAuthGuard } from "../plugins/access";
import type { ApiKeyOption } from "../plugins/auth";

export interface SetupRoutesOptions {
  application: Application;
  apiKey?: ApiKeyOption;
  /** Replaces the OpenRouter price list request (tests). */
  fetchPrices?: typeof fetchOpenRouterPrices;
}

type TrialJob =
  | { status: "running"; topic: string; startedAt: string }
  | { status: "done"; topic: string; startedAt: string; result: TrialResult };

/** Subjects as the wizard stores them: one per line or comma. */
export const subjectsOf = (value: string | undefined): string[] =>
  (value ?? "")
    .split(/[\n,]/)
    .map((subject) => subject.trim())
    .filter(Boolean);

/**
 * What the setup wizard needs beyond the settings API (ADR-057): model presets with estimated
 * cost, a trial article that publishes nothing, and the status page.
 */
export function registerSetupRoutes(
  app: FastifyInstance,
  { application, apiKey, fetchPrices = fetchOpenRouterPrices }: SetupRoutesOptions
): void {
  app.addHook("onRequest", createAuthGuard({ apiKey, access: application.access }));
  const jobs = new Map<string, TrialJob>();

  app.get(
    "/setup/presets",
    {
      schema: {
        summary: "Model presets with estimated cost",
        description:
          "Economy, Balanced and Quality, resolved against the models OpenRouter offers now, with the estimated USD per article and per month at a weekly rhythm (`perWeek`, default 3). Without OpenRouter's price list the presets come without estimates.",
        tags: ["setup"],
        querystring: {
          type: "object",
          properties: { perWeek: { type: "integer", minimum: 1, maximum: 21 } }
        }
      }
    },
    async (request) => {
      const perWeek = (request.query as { perWeek?: number }).perWeek ?? 3;
      const prices = await fetchPrices();
      return {
        pricesAvailable: prices !== null,
        presets: resolvePresets(prices).map((preset) => ({
          ...preset,
          costPerMonth:
            preset.costPerArticle === null
              ? null
              : preset.costPerArticle * articlesPerMonth(perWeek)
        }))
      };
    }
  );

  app.post(
    "/setup/trial",
    {
      schema: {
        summary: "Write a trial article",
        description:
          "One article with the active settings on a throwaway copy of the database, published nowhere. Defaults to the first of `OPENBLOG_SUBJECTS`. Answers `202 { jobId }`; poll `GET /setup/trial/{jobId}`. One trial at a time.",
        tags: ["setup"],
        body: {
          type: "object",
          additionalProperties: false,
          properties: { topic: { type: "string", minLength: 3, maxLength: 200 } }
        }
      }
    },
    async (request, reply) => {
      const given = (request.body as { topic?: string } | undefined)?.topic?.trim();
      const topic = given || subjectsOf(application.config.OPENBLOG_SUBJECTS)[0];
      if (!topic) {
        throw new ApiError(400, "no_topic", "Name a topic, or save the blog's subjects first");
      }
      if ([...jobs.values()].some((job) => job.status === "running")) {
        throw new ApiError(409, "trial_running", "A trial article is already being written");
      }
      const jobId = randomUUID();
      const startedAt = new Date().toISOString();
      jobs.set(jobId, { status: "running", topic, startedAt });
      void application
        .trialArticle({ topic })
        .catch((error: unknown): TrialResult => ({
          status: "failed",
          topic,
          title: null,
          markdown: null,
          metaDescription: null,
          category: null,
          tags: [],
          violations: [],
          totalTokens: 0,
          costUsd: 0,
          durationMs: 0,
          error: {
            code: (error as { code?: string }).code ?? "failed",
            message: error instanceof Error ? error.message : String(error)
          }
        }))
        .then((result) => {
          jobs.set(jobId, { status: "done", topic, startedAt, result });
        });
      reply.code(202);
      return { jobId, topic };
    }
  );

  app.get<{ Params: { jobId: string } }>(
    "/setup/trial/:jobId",
    {
      schema: {
        summary: "State of a trial article",
        tags: ["setup"],
        params: { type: "object", properties: { jobId: { type: "string" } } }
      }
    },
    async (request) => {
      const job = jobs.get(request.params.jobId);
      if (!job) throw new ApiError(404, "not_found", "No such trial");
      return job;
    }
  );

  app.get(
    "/overview",
    {
      schema: {
        summary: "Status page",
        description:
          "Whether the automatic pipeline is on, the next article slot, this month's spending against the cap, the latest runs, and problems that need the owner, in plain words.",
        tags: ["setup"]
      }
    },
    async () => {
      const config = application.config;
      const scheduler = application.scheduler?.status();
      const runs = await application.listRuns(5);
      const problems: string[] = [];
      if (createTextProviders(config).length === 0) {
        problems.push("No AI provider is set up: add one in Settings.");
      }
      if (subjectsOf(config.OPENBLOG_SUBJECTS).length === 0) {
        problems.push("The blog's subjects are not set: the agent cannot choose topics.");
      }
      const last = scheduler?.recentRuns[0];
      if (last?.status === "failed") {
        problems.push(
          `The last automatic call failed: ${last.detail ?? last.reason ?? "unknown error"}.`
        );
      }
      const pause = scheduler?.autopilot?.pause ?? null;
      if (pause?.needsUser) {
        problems.push(`The autopilot is paused until you fix this: ${pause.detail}.`);
      }
      const reverted = scheduler?.autopilot?.reverted ?? [];
      if (reverted.length > 0) {
        problems.push(
          `${reverted.length} published article${reverted.length === 1 ? " was" : "s were"} set back to draft because the page did not show it; approve ${reverted.length === 1 ? "it" : "them"} again once the blog works.`
        );
      }
      if (scheduler?.blockedBy?.reason === "max_cost_per_month") {
        problems.push("This month's budget is used up: the next article waits for next month.");
      }
      return {
        setupCompleted: application.access?.status().setupCompleted ?? false,
        autopilot: {
          enabled: config.OPENBLOG_SCHEDULER_ENABLED,
          /** Unattended: candidates, revisions, resumes and discards need nobody (ADR-058). */
          unattended: config.OPENBLOG_AUTOPILOT,
          /** Paused by its self-protection (ADR-059): why, since when, the last probe. */
          pause: scheduler?.autopilot?.pause ?? null,
          intervalMinutes: config.OPENBLOG_SCHEDULE_INTERVAL_MINUTES,
          policy: config.OPENBLOG_PUBLICATION_POLICY
        },
        rhythm: scheduler?.rhythm ?? null,
        month: scheduler?.month ?? null,
        blockedBy: scheduler?.blockedBy ?? null,
        lastCall: last ?? null,
        acceptedWaiting: scheduler?.acceptedWaiting ?? 0,
        // What the autopilot decided lately (accepted, revised, resumed, discarded), newest first.
        autopilotActivity: (scheduler?.recentRuns ?? [])
          .filter((call) => call.detail?.includes("autopilot "))
          .slice(0, 5)
          .map((call) => ({ at: call.startedAt, detail: call.detail })),
        recentRuns: runs.map((run) => ({
          workflowId: run.workflowId,
          topic: run.topic,
          status: run.status,
          createdAt: run.createdAt,
          costUsd: run.costUsd
        })),
        problems
      };
    }
  );
}
