import type { FastifyInstance } from "fastify";

import {
  BacklogError,
  ResearchError,
  SourcesConfigError,
  type Application,
  type CandidateStatus,
  type ResearchService
} from "@openblog/app";
import { ARTICLE_TYPES } from "@openblog/types";

import { ApiError } from "../errors";
import { createAuthGuard } from "../plugins/access";
import type { ApiKeyOption } from "../plugins/auth";

export interface TopicRoutesOptions {
  application: Application;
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

const STATUSES = ["new", "accepted", "dropped", "used"] as const;

const nullableString = { type: ["string", "null"] } as const;

const candidate = {
  type: "object",
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    url: { type: "string" },
    source: { type: "string" },
    summary: nullableString,
    publishedAt: nullableString,
    collectedAt: { type: "string" },
    score: { type: "integer", description: "0 to 100." },
    breakdown: {
      type: "object",
      additionalProperties: { type: "number" },
      description: "Points per factor: recency, source, keywords, overlap."
    },
    motivation: { type: "string" },
    status: { type: "string", enum: STATUSES },
    brief: { type: ["object", "null"], additionalProperties: true },
    decidedBy: nullableString,
    decisionNote: nullableString,
    decidedAt: nullableString,
    workflowId: nullableString,
    enrichment: {
      type: ["object", "null"],
      description:
        "The model's proposal (angle, workingTitle, targetKeyword, motivation); informative, the score ignores it.",
      additionalProperties: true
    },
    judgment: {
      type: ["object", "null"],
      description:
        "The model's judgment when the autopilot shortlisted it (relevance, timeliness, value, risk 0-10, reason; ADR-062).",
      additionalProperties: true
    },
    subject: {
      ...nullableString,
      description: "The subject of the editorial profile it was found for (automatic sources)."
    },
    createdAt: { type: "string" },
    updatedAt: { type: "string" }
  }
} as const;

const sourceReport = {
  type: "object",
  properties: {
    name: { type: "string" },
    type: { type: "string" },
    url: { type: "string" },
    status: { type: "string", enum: ["ok", "failed"] },
    count: { type: "integer" },
    error: {
      type: "object",
      properties: { code: { type: "string" }, message: { type: "string" } }
    },
    warnings: { type: "array", items: { type: "string" } }
  }
} as const;

const briefProperties = {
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
  maxWords: { type: "integer", minimum: 1, maximum: 20000 },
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
} as const;

const BACKLOG_STATUS: Record<string, number> = {
  not_found: 404,
  ambiguous_id: 409,
  invalid_state: 409,
  invalid_input: 400
};

const RESEARCH_STATUS: Record<string, number> = {
  sources_not_configured: 503,
  backlog_unavailable: 503,
  llm_unavailable: 503
};

/** Turns the backlog's typed errors into the API's, so clients see stable codes. */
function translate(error: unknown): never {
  if (error instanceof BacklogError) {
    throw new ApiError(BACKLOG_STATUS[error.code] ?? 400, error.code, error.message);
  }
  if (error instanceof ResearchError) {
    throw new ApiError(RESEARCH_STATUS[error.code] ?? 503, error.code, error.message);
  }
  if (error instanceof SourcesConfigError) {
    throw new ApiError(503, "sources_invalid", error.message);
  }
  throw error;
}

/** The topic backlog endpoints: every route here needs the API key. */
export async function registerTopicRoutes(
  app: FastifyInstance,
  { application, apiKey }: TopicRoutesOptions
): Promise<void> {
  app.addHook("onRequest", createAuthGuard({ apiKey, access: application.access }));

  const research = (): ResearchService => {
    if (!application.research) {
      throw new ApiError(
        503,
        "backlog_unavailable",
        "The topic backlog needs the SQLite memory store"
      );
    }
    return application.research;
  };

  app.get(
    "/schedule/status",
    {
      schema: {
        summary: "State of the automatic pipeline",
        description:
          "The latest `schedule run-once` calls (from any process sharing the database), runs and cost of the last 24 hours against `OPENBLOG_SCHEDULE_*`, the limit that would stop a call now, and how many accepted candidates wait.",
        tags: ["schedule"],
        response: {
          200: {
            type: "object",
            properties: {
              recentRuns: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    startedAt: { type: "string" },
                    finishedAt: { type: "string" },
                    status: { type: "string" },
                    reason: nullableString,
                    detail: nullableString,
                    candidateId: nullableString,
                    workflowId: nullableString,
                    runStatus: nullableString,
                    collected: {
                      type: ["object", "null"],
                      additionalProperties: { type: "number" }
                    }
                  }
                }
              },
              last24h: {
                type: "object",
                properties: { runs: { type: "integer" }, costUsd: { type: "number" } }
              },
              limits: {
                type: "object",
                properties: {
                  maxRunsPerDay: { type: ["integer", "null"] },
                  maxCostPerDay: { type: ["number", "null"] },
                  allowedWindow: nullableString,
                  insideWindow: { type: "boolean" }
                }
              },
              blockedBy: {
                type: ["object", "null"],
                properties: { reason: { type: "string" }, detail: { type: "string" } }
              },
              acceptedWaiting: { type: "integer" },
              month: {
                type: "object",
                properties: { costUsd: { type: "number" }, cap: { type: ["number", "null"] } }
              },
              rhythm: {
                type: "object",
                properties: {
                  postsPerWeek: { type: ["integer", "null"] },
                  publishDays: { type: ["array", "null"], items: { type: "string" } },
                  publishTime: nullableString,
                  timezone: { type: "string" },
                  nextSlot: nullableString
                }
              }
            }
          },
          503: errorResponse
        }
      }
    },
    async () => {
      if (!application.scheduler) {
        throw new ApiError(
          503,
          "backlog_unavailable",
          "The scheduler needs the SQLite memory store"
        );
      }
      return application.scheduler.status();
    }
  );

  app.get(
    "/calendar",
    {
      schema: {
        summary: "The publishing calendar",
        description:
          "Read-only (ADR-067): whether the calendar runs (autopilot, `publish_if_gate_passes`, a buffer and a rhythm), the ready articles against `OPENBLOG_CALENDAR_BUFFER`, the slots of the next two weeks with the article that took each, the ready articles without a slot (next first) and the latest ones that went live.",
        tags: ["schedule"],
        response: { 503: errorResponse }
      }
    },
    async () => {
      const view = application.scheduler?.calendar();
      if (!view) {
        throw new ApiError(
          503,
          "backlog_unavailable",
          "The calendar needs the SQLite memory store"
        );
      }
      return view;
    }
  );

  app.get<{ Querystring: { status?: CandidateStatus; limit?: number } }>(
    "/topics",
    {
      schema: {
        summary: "List the topic backlog",
        description: "Candidates, best score first.",
        tags: ["topics"],
        querystring: {
          type: "object",
          properties: {
            status: { type: "string", enum: STATUSES },
            limit: { type: "integer", minimum: 1, maximum: 500, default: 100 }
          }
        },
        response: {
          200: {
            type: "object",
            properties: { candidates: { type: "array", items: candidate } },
            required: ["candidates"]
          },
          503: errorResponse
        }
      }
    },
    async (request) => ({
      candidates: research().list({
        status: request.query.status,
        limit: request.query.limit ?? 100
      })
    })
  );

  app.get(
    "/topics/sources",
    {
      schema: {
        summary: "Where topics come from",
        description:
          "The sources file (or why it cannot be read) and the sources the agent found by itself (ADR-061): feeds it reads (`active`), feeds it pruned (`dropped`, with the reason) and sites it looked at and turned down (`rejected`). Read-only.",
        tags: ["topics"]
      }
    },
    async () => research().sources()
  );

  app.post(
    "/topics/collect",
    {
      schema: {
        summary: "Collect topic candidates from the configured sources",
        description:
          "Reads the sources of `OPENBLOG_RESEARCH_SOURCES_FILE` and, with subjects, the automatic sources (Wikipedia, the feeds the agent keeps, feed discovery and gap analysis, ADR-061), scores the candidates and stores the new ones. Repeating it does not duplicate. Runs while the request waits; a failing source is reported in `sources`.",
        tags: ["topics"],
        response: {
          200: {
            type: "object",
            properties: {
              sources: { type: "array", items: sourceReport },
              counts: {
                type: "object",
                properties: {
                  created: { type: "integer" },
                  refreshed: { type: "integer" },
                  unchanged: { type: "integer" },
                  skipped: { type: "integer" },
                  autoAccepted: { type: "integer" }
                }
              },
              skipped: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    title: { type: "string" },
                    url: { type: "string" },
                    coveredBy: { type: "string" }
                  }
                }
              },
              enrichment: { type: "object", additionalProperties: true },
              automatic: {
                type: "object",
                additionalProperties: true,
                description:
                  "Feeds added and dropped, and the gap analysis, when the automatic sources ran."
              },
              candidates: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    ...candidate.properties,
                    outcome: { type: "string", enum: ["created", "refreshed", "unchanged"] }
                  }
                }
              }
            }
          },
          503: errorResponse
        }
      }
    },
    async () => {
      try {
        return await research().collect();
      } catch (error) {
        return translate(error);
      }
    }
  );

  app.post<{
    Params: { id: string };
    Body?: { acceptedBy?: string; brief?: Record<string, unknown>; useEnrichment?: boolean };
  }>(
    "/topics/:id/accept",
    {
      schema: {
        summary: "Accept a candidate for generation",
        description:
          "Only an accepted candidate is picked up for a run. The optional `brief` (everything but the topic, which is the candidate's title) is stored with it.",
        tags: ["topics"],
        params: idParams,
        body: {
          type: ["object", "null"],
          properties: {
            acceptedBy: { type: "string", minLength: 1, maxLength: 100 },
            useEnrichment: {
              type: "boolean",
              description:
                "Put the proposed keyword and angle in the brief; the fields of `brief` win."
            },
            brief: {
              type: "object",
              properties: briefProperties,
              additionalProperties: false
            }
          },
          additionalProperties: false
        },
        response: {
          200: candidate,
          400: errorResponse,
          404: errorResponse,
          409: errorResponse,
          503: errorResponse
        }
      }
    },
    async (request) => {
      try {
        return research().accept(request.params.id, {
          by: request.body?.acceptedBy ?? "api",
          brief: request.body?.brief,
          useEnrichment: request.body?.useEnrichment
        });
      } catch (error) {
        return translate(error);
      }
    }
  );

  app.post<{ Params: { id: string } }>(
    "/topics/:id/enrich",
    {
      schema: {
        summary: "Ask the model for an article angle",
        description:
          "Proposes an angle, a working title, a target keyword and a motivation for the candidate, and stores them. Costs one model call (more if the reply is invalid); it never changes the score. Runs while the request waits.",
        tags: ["topics"],
        params: idParams,
        response: {
          200: candidate,
          404: errorResponse,
          409: errorResponse,
          502: errorResponse,
          503: errorResponse
        }
      }
    },
    async (request) => {
      try {
        return await research().enrich(request.params.id);
      } catch (error) {
        if (
          error instanceof BacklogError ||
          error instanceof ResearchError ||
          error instanceof SourcesConfigError
        ) {
          return translate(error);
        }
        // The model could not give a valid proposal: not the client's fault, not ours.
        request.log.warn({ err: error }, "Enrichment failed");
        throw new ApiError(502, "enrichment_failed", "The model did not return a usable proposal");
      }
    }
  );

  app.post<{ Params: { id: string }; Body?: { droppedBy?: string; reason?: string } }>(
    "/topics/:id/drop",
    {
      schema: {
        summary: "Drop a candidate",
        description: "A dropped candidate is kept and is never offered as `new` again.",
        tags: ["topics"],
        params: idParams,
        body: {
          type: ["object", "null"],
          properties: {
            droppedBy: { type: "string", minLength: 1, maxLength: 100 },
            reason: { type: "string", minLength: 1, maxLength: 1000 }
          },
          additionalProperties: false
        },
        response: {
          200: candidate,
          404: errorResponse,
          409: errorResponse,
          503: errorResponse
        }
      }
    },
    async (request) => {
      try {
        return research().drop(request.params.id, {
          by: request.body?.droppedBy ?? "api",
          reason: request.body?.reason
        });
      } catch (error) {
        return translate(error);
      }
    }
  );
}
