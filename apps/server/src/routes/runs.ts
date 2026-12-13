import type { FastifyInstance } from "fastify";

import type { Application } from "@openblog/app";
import { BacklogError } from "@openblog/app";
import { ApprovalError, ReviewError } from "@openblog/graph";
import {
  ARTICLE_TYPES,
  articleBriefSchema,
  formatBriefIssues,
  type ArticleBrief
} from "@openblog/types";
import { ZodError } from "zod";

import { ApiError } from "../errors";
import { createAuthGuard } from "../plugins/access";
import type { ApiKeyOption } from "../plugins/auth";
import type { RunQueue } from "../run-queue";

export interface RunRoutesOptions {
  application: Application;
  queue: RunQueue;
  apiKey?: ApiKeyOption;
}

const errorResponse = {
  type: "object",
  properties: { error: { type: "string" }, code: { type: "string" } },
  required: ["error", "code"]
} as const;

const idParams = {
  type: "object",
  properties: { id: { type: "string", minLength: 1, maxLength: 100 } },
  required: ["id"]
} as const;

const startBody = {
  type: "object",
  properties: {
    topic: { type: "string", minLength: 1, maxLength: 500 },
    force: { type: "boolean" },
    language: {
      type: "string",
      pattern: "^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$",
      description: "Language code of the article, e.g. `en` or `it`."
    },
    audience: { type: "string", minLength: 1, maxLength: 300 },
    tone: { type: "string", minLength: 1, maxLength: 200 },
    targetKeyword: { type: "string", minLength: 1, maxLength: 100 },
    secondaryKeywords: {
      type: "array",
      items: { type: "string", minLength: 1, maxLength: 100 },
      maxItems: 20
    },
    minWords: { type: "integer", minimum: 1, maximum: 20000 },
    maxWords: {
      type: "integer",
      minimum: 1,
      maximum: 20000,
      description: "Must not be smaller than `minWords`."
    },
    notes: { type: "string", minLength: 1, maxLength: 2000 },
    sources: {
      type: "array",
      minItems: 1,
      maxItems: 5,
      items: { type: "string", format: "uri", maxLength: 2000, pattern: "^https?://" },
      description: "Pages the article is grounded in; read first and listed as references."
    },
    articleType: {
      type: "string",
      enum: [...ARTICLE_TYPES],
      description: "Article type: its structure, length and extra checks follow it (ADR-063)."
    }
  },
  required: ["topic"],
  additionalProperties: false
} as const;

/** `POST /topics/{id}/generate`: the brief fields of `POST /runs` without the topic (the candidate's title). */
const generateBodyProperties = Object.fromEntries(
  Object.entries(startBody.properties).filter(([name]) => name !== "topic")
);

const acceptedResponse = {
  type: "object",
  properties: {
    workflowId: { type: "string" },
    status: { type: "string", enum: ["started"] }
  },
  required: ["workflowId", "status"]
} as const;

const review = {
  type: ["object", "null"],
  properties: {
    overall: { type: "number" },
    scores: { type: "object", additionalProperties: { type: "number" } },
    rationale: { type: "string" }
  }
} as const;

const runSummary = {
  type: "object",
  properties: {
    workflowId: { type: "string" },
    topic: { type: "string" },
    status: { type: "string" },
    failedStep: { type: ["string", "null"] },
    errorCode: { type: ["string", "null"] },
    createdAt: { type: "string" },
    settingsVersion: {
      type: ["integer", "null"],
      description: "Stored settings version the run started with; null without stored settings."
    },
    totalTokens: { type: "number" },
    costUsd: { type: "number" },
    review,
    models: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "The model each step last used."
    },
    articleType: {
      type: ["string", "null"],
      description: "The article type of the brief (ADR-063); null without one."
    }
  }
} as const;

const stepUsage = {
  type: ["object", "null"],
  properties: {
    calls: { type: "number" },
    promptTokens: { type: "number" },
    completionTokens: { type: "number" },
    totalTokens: { type: "number" },
    costUsd: { type: "number" }
  }
} as const;

const runDetails = {
  type: "object",
  properties: {
    ...runSummary.properties,
    errorMessage: { type: ["string", "null"] },
    completedAt: { type: ["string", "null"] },
    steps: {
      type: "array",
      items: {
        type: "object",
        properties: {
          step: { type: "string" },
          status: { type: "string", enum: ["succeeded", "failed"] },
          attempt: { type: "number" },
          errorCode: { type: ["string", "null"] },
          errorMessage: { type: ["string", "null"] },
          startedAt: { type: "string" },
          completedAt: { type: "string" },
          usage: stepUsage,
          model: { type: ["string", "null"] }
        }
      }
    },
    decisions: {
      type: "array",
      description: "Rejections and revisions by reviewers, oldest first.",
      items: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["reject", "revise", "resume", "discard", "unpublish"] },
          actor: { type: "string" },
          note: { type: "string", description: "The reason, or the feedback for the writer." },
          createdAt: { type: "string" }
        }
      }
    }
  }
} as const;

const APPROVAL_STATUS: Record<string, number> = {
  not_found: 404,
  already_published: 409,
  already_rejected: 409,
  gate_not_passed: 422,
  not_publishable: 422,
  memory_unavailable: 503
};

const REVIEW_STATUS: Record<string, number> = {
  not_found: 404,
  already_published: 409,
  already_rejected: 409,
  already_discarded: 409,
  invalid_state: 409,
  invalid_input: 400,
  memory_unavailable: 503
};

/** The run endpoints: every route here needs the API key. */
export async function registerRunRoutes(
  app: FastifyInstance,
  { application, queue, apiKey }: RunRoutesOptions
): Promise<void> {
  const { workflow } = application;
  // Runs queued or executing in this process; a second resume of the same run is refused.
  const inFlight = new Set<string>();

  app.addHook("onRequest", createAuthGuard({ apiKey, access: application.access }));

  const reserveSlot = () => {
    const slot = queue.reserve();
    if (!slot) {
      throw new ApiError(429, "queue_full", "Too many runs in progress; try again later", {
        "retry-after": "30"
      });
    }
    return slot;
  };

  app.post<{ Body: ArticleBrief & { force?: boolean } }>(
    "/runs",
    {
      schema: {
        summary: "Start a run",
        description:
          "Registers a run and executes it in the background. Poll `GET /runs/{id}` for the outcome. Besides `topic`, the body takes the article brief (language, audience, tone, keywords, word range, notes); a run with only a topic uses the configured defaults.",
        tags: ["runs"],
        body: startBody,
        response: {
          202: acceptedResponse,
          400: errorResponse,
          429: errorResponse,
          503: errorResponse
        }
      }
    },
    async (request, reply) => {
      const { force, ...brief } = request.body;
      const checked = articleBriefSchema.safeParse(brief);
      if (!checked.success) {
        throw new ApiError(400, "invalid_brief", formatBriefIssues(checked.error));
      }

      const slot = reserveSlot();
      try {
        const pending = await workflow.begin({ ...checked.data, force }).catch((error: unknown) => {
          if (error instanceof ZodError) {
            throw new ApiError(400, "invalid_brief", formatBriefIssues(error));
          }
          throw error;
        });
        const id = pending.workflowId;
        if (!id) {
          throw new ApiError(503, "memory_unavailable", "Runs need a memory store to be inspected");
        }
        inFlight.add(id);
        slot.run(() => pending.execute().finally(() => inFlight.delete(id)));
        return reply.status(202).send({ workflowId: id, status: "started" });
      } catch (error) {
        slot.release();
        throw error;
      }
    }
  );

  app.post<{ Params: { id: string }; Body?: Partial<ArticleBrief> & { force?: boolean } }>(
    "/topics/:id/generate",
    {
      schema: {
        summary: "Generate an article from a topic candidate now",
        description:
          "Starts a normal run from a `new` or `accepted` candidate, in the background like `POST /runs`: the topic is the candidate's title, the brief is the stored one with the fields of the body on top, and the candidate's page grounds the article unless the brief names sources. The candidate becomes `used`. Poll `GET /runs/{id}`.",
        tags: ["topics"],
        params: idParams,
        body: {
          type: ["object", "null"],
          properties: generateBodyProperties,
          additionalProperties: false
        },
        response: {
          202: {
            type: "object",
            properties: {
              ...acceptedResponse.properties,
              candidateId: { type: "string" }
            },
            required: ["workflowId", "status", "candidateId"]
          },
          400: errorResponse,
          404: errorResponse,
          409: errorResponse,
          429: errorResponse,
          503: errorResponse
        }
      }
    },
    async (request, reply) => {
      const research = application.research;
      if (!research) {
        throw new ApiError(
          503,
          "backlog_unavailable",
          "The topic backlog needs the SQLite memory store"
        );
      }
      const { force, ...overrides } = request.body ?? {};
      let prepared;
      try {
        prepared = research.briefForGeneration(request.params.id, overrides);
      } catch (error) {
        if (error instanceof BacklogError) {
          const status = { not_found: 404, ambiguous_id: 409, invalid_state: 409 }[
            error.code as string
          ];
          throw new ApiError(status ?? 400, error.code, error.message);
        }
        throw error;
      }

      const slot = reserveSlot();
      try {
        const pending = await workflow.begin({ ...prepared.brief, force });
        const id = pending.workflowId;
        if (!id) {
          throw new ApiError(503, "memory_unavailable", "Runs need a memory store to be inspected");
        }
        // Marked before it executes, like the scheduler: a crash leaves a resumable run, never a
        // candidate that would be generated twice.
        research.markUsed(prepared.candidate.id, id);
        inFlight.add(id);
        slot.run(() => pending.execute().finally(() => inFlight.delete(id)));
        return reply
          .status(202)
          .send({ workflowId: id, status: "started", candidateId: prepared.candidate.id });
      } catch (error) {
        slot.release();
        throw error;
      }
    }
  );

  app.get<{ Querystring: { limit?: number } }>(
    "/runs",
    {
      schema: {
        summary: "List the most recent runs",
        tags: ["runs"],
        querystring: {
          type: "object",
          properties: { limit: { type: "integer", minimum: 1, maximum: 100, default: 20 } }
        },
        response: {
          200: {
            type: "object",
            properties: { runs: { type: "array", items: runSummary } },
            required: ["runs"]
          }
        }
      }
    },
    async (request) => ({ runs: await application.listRuns(request.query.limit ?? 20) })
  );

  app.get(
    "/runs/queue",
    {
      schema: {
        summary: "State of the run queue",
        description:
          "Runs executing and waiting in this server process, the limits, and the ids of the runs queued or executing.",
        tags: ["runs"],
        response: {
          200: {
            type: "object",
            properties: {
              running: { type: "integer" },
              waiting: { type: "integer" },
              concurrency: { type: "integer" },
              maxQueued: { type: "integer" },
              active: { type: "array", items: { type: "string" } }
            },
            required: ["running", "waiting", "concurrency", "maxQueued", "active"]
          }
        }
      }
    },
    async () => ({ ...queue.stats, active: [...inFlight] })
  );

  app.get<{ Params: { id: string } }>(
    "/runs/:id/article",
    {
      schema: {
        summary: "Brief, stored article and quality gate result of a run",
        description:
          "What a reviewer reads before approving, rejecting or revising: the brief, the stored Markdown with SEO metadata, category and tags, and the violations of the latest quality gate. `article` is null until the run stored one.",
        tags: ["runs"],
        params: idParams,
        response: {
          200: {
            type: "object",
            properties: {
              workflowId: { type: "string" },
              status: { type: "string" },
              brief: { type: ["object", "null"], additionalProperties: true },
              article: {
                type: ["object", "null"],
                properties: {
                  title: { type: ["string", "null"] },
                  slug: { type: ["string", "null"] },
                  category: { type: ["string", "null"] },
                  tags: { type: "array", items: { type: "string" } },
                  markdown: { type: "string" },
                  seo: { type: "object", additionalProperties: true },
                  reviewState: { type: "string" },
                  gatePassed: { type: ["boolean", "null"] }
                }
              },
              quality: {
                type: ["object", "null"],
                properties: {
                  passed: { type: "boolean" },
                  violations: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        code: { type: "string" },
                        severity: { type: "string" },
                        message: { type: "string" }
                      }
                    }
                  }
                }
              },
              verification: {
                type: ["object", "null"],
                description:
                  "The claim check of a grounded run (ADR-064): when, how many claims and sources, each final claim with its verdict, source and excerpt, and the claims corrected or removed. Null without sources or with the check off.",
                additionalProperties: true
              },
              cover: {
                type: ["object", "null"],
                description:
                  "The cover image (ADR-066): `kind` (`stock` or `generated`), `source`, title, author, license and their links, `alt` text, the search `query` or the image `prompt`, `relevance`, `costUsd`, and whether a file is `stored` for publishing. Null when none was chosen.",
                additionalProperties: true
              }
            }
          },
          404: errorResponse
        }
      }
    },
    async (request) => {
      const view = await application.getRunArticle(request.params.id);
      if (!view) {
        throw new ApiError(404, "not_found", `Run ${request.params.id} was not found`);
      }
      return view;
    }
  );

  app.get<{ Params: { id: string } }>(
    "/runs/:id",
    {
      schema: {
        summary: "Status and steps of a run",
        tags: ["runs"],
        params: idParams,
        response: { 200: runDetails, 404: errorResponse }
      }
    },
    async (request) => {
      const run = await application.getRun(request.params.id);
      if (!run) {
        throw new ApiError(404, "not_found", `Run ${request.params.id} was not found`);
      }
      return run;
    }
  );

  app.post<{ Params: { id: string }; Body?: { force?: boolean } }>(
    "/runs/:id/resume",
    {
      schema: {
        summary: "Resume a run that did not publish",
        description: "Continues from the last good step, in the background.",
        tags: ["runs"],
        params: idParams,
        body: {
          type: ["object", "null"],
          properties: { force: { type: "boolean" } },
          additionalProperties: false
        },
        response: {
          202: acceptedResponse,
          404: errorResponse,
          409: errorResponse,
          429: errorResponse
        }
      }
    },
    async (request, reply) => {
      const { id } = request.params;
      const run = await application.getRun(id);
      if (!run) {
        throw new ApiError(404, "not_found", `Run ${id} was not found`);
      }
      if (run.status === "published") {
        throw new ApiError(409, "already_published", `Run ${id} is already published`);
      }
      if (run.status === "rejected") {
        throw new ApiError(409, "already_rejected", `Run ${id} was rejected and cannot be resumed`);
      }
      if (run.status === "discarded") {
        throw new ApiError(
          409,
          "already_discarded",
          `Run ${id} was discarded by the autopilot and cannot be resumed`
        );
      }
      if (inFlight.has(id)) {
        throw new ApiError(409, "already_running", `Run ${id} is already queued or running`);
      }

      const slot = reserveSlot();
      inFlight.add(id);
      slot.run(() =>
        workflow.resume(id, { force: request.body?.force }).finally(() => inFlight.delete(id))
      );
      return reply.status(202).send({ workflowId: id, status: "started" });
    }
  );

  app.post<{ Params: { id: string }; Body?: { approvedBy?: string; overrideReason?: string } }>(
    "/runs/:id/approve",
    {
      schema: {
        summary: "Publish a stored article live",
        description:
          "An article that failed the quality gate needs `overrideReason`. Runs while the request waits.",
        tags: ["runs"],
        params: idParams,
        body: {
          type: ["object", "null"],
          properties: {
            approvedBy: { type: "string", minLength: 1, maxLength: 100 },
            overrideReason: { type: "string", minLength: 1, maxLength: 1000 }
          },
          additionalProperties: false
        },
        response: {
          200: {
            type: "object",
            properties: {
              workflowId: { type: "string" },
              title: { type: "string" },
              slug: { type: "string" },
              status: { type: "string", enum: ["published"] }
            }
          },
          502: errorResponse,
          404: errorResponse,
          409: errorResponse,
          422: errorResponse,
          503: errorResponse
        }
      }
    },
    async (request, reply) => {
      const { id } = request.params;
      try {
        const result = await workflow.approve(id, {
          approvedBy: request.body?.approvedBy ?? "api",
          overrideReason: request.body?.overrideReason
        });
        if (result.status !== "published") {
          throw new ApiError(
            502,
            result.failure?.code ?? "publish_failed",
            result.failure?.message ?? "Publisher did not confirm the publication"
          );
        }
        return reply.send({
          workflowId: result.workflowId,
          title: result.title,
          slug: result.slug,
          status: result.status
        });
      } catch (error) {
        if (error instanceof ApprovalError) {
          throw new ApiError(APPROVAL_STATUS[error.code] ?? 400, error.code, error.message);
        }
        throw error;
      }
    }
  );

  app.post<{ Params: { id: string }; Body: { reason: string; rejectedBy?: string } }>(
    "/runs/:id/reject",
    {
      schema: {
        summary: "Reject a stored article",
        description:
          "Closes a `needs_review` or `awaiting_approval` run as `rejected` (terminal); it can no longer be approved, revised or resumed. A draft already sent to a target stays there.",
        tags: ["runs"],
        params: idParams,
        body: {
          type: "object",
          properties: {
            reason: { type: "string", minLength: 1, maxLength: 1000 },
            rejectedBy: { type: "string", minLength: 1, maxLength: 100 }
          },
          required: ["reason"],
          additionalProperties: false
        },
        response: {
          200: {
            type: "object",
            properties: {
              workflowId: { type: "string" },
              status: { type: "string", enum: ["rejected"] }
            }
          },
          400: errorResponse,
          404: errorResponse,
          409: errorResponse,
          503: errorResponse
        }
      }
    },
    async (request, reply) => {
      const { id } = request.params;
      if (inFlight.has(id)) {
        throw new ApiError(409, "already_running", `Run ${id} is already queued or running`);
      }
      try {
        const result = await workflow.reject(id, {
          rejectedBy: request.body.rejectedBy ?? "api",
          reason: request.body.reason
        });
        return reply.send(result);
      } catch (error) {
        if (error instanceof ReviewError) {
          throw new ApiError(REVIEW_STATUS[error.code] ?? 400, error.code, error.message);
        }
        throw error;
      }
    }
  );

  app.post<{ Params: { id: string }; Body: { feedback: string; revisedBy?: string } }>(
    "/runs/:id/revise",
    {
      schema: {
        summary: "Send a stored article back to the writer",
        description:
          "For a `needs_review` or `awaiting_approval` run. Runs the writer again with the feedback, then editor, SEO, quality gate, review, classification and publisher under the usual policy, in the background. Poll `GET /runs/{id}`.",
        tags: ["runs"],
        params: idParams,
        body: {
          type: "object",
          properties: {
            feedback: { type: "string", minLength: 1, maxLength: 4000 },
            revisedBy: { type: "string", minLength: 1, maxLength: 100 }
          },
          required: ["feedback"],
          additionalProperties: false
        },
        response: {
          202: acceptedResponse,
          400: errorResponse,
          404: errorResponse,
          409: errorResponse,
          429: errorResponse,
          503: errorResponse
        }
      }
    },
    async (request, reply) => {
      const { id } = request.params;
      if (inFlight.has(id)) {
        throw new ApiError(409, "already_running", `Run ${id} is already queued or running`);
      }

      let pending;
      try {
        pending = await workflow.revise(id, {
          revisedBy: request.body.revisedBy ?? "api",
          feedback: request.body.feedback
        });
      } catch (error) {
        if (error instanceof ReviewError) {
          throw new ApiError(REVIEW_STATUS[error.code] ?? 400, error.code, error.message);
        }
        throw error;
      }

      const slot = reserveSlot();
      inFlight.add(id);
      slot.run(() => pending.execute().finally(() => inFlight.delete(id)));
      return reply.status(202).send({ workflowId: id, status: "started" });
    }
  );
}
