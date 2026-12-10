// The dashboard's only way to the system: the HTTP API of @openblog/server (ADR-051).
// No database, provider or publisher code is reachable from here.

export interface RunReview {
  overall: number;
  scores: Record<string, number>;
  rationale: string;
}

export interface RunSummary {
  workflowId: string;
  topic: string;
  status: string;
  failedStep: string | null;
  errorCode: string | null;
  createdAt: string;
  settingsVersion: number | null;
  totalTokens: number;
  costUsd: number;
  review: RunReview | null;
  models: Record<string, string>;
}

export interface StepUsage {
  calls?: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  costUsd?: number;
}

export interface RunStep {
  step: string;
  status: "succeeded" | "failed";
  attempt: number;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string;
  usage: StepUsage | null;
  model: string | null;
}

export interface RunDecision {
  action: "reject" | "revise";
  actor: string;
  note: string;
  createdAt: string;
}

export interface RunDetails extends RunSummary {
  errorMessage: string | null;
  completedAt: string | null;
  steps: RunStep[];
  decisions: RunDecision[];
}

export interface Violation {
  code: string;
  severity: string;
  message: string;
}

export interface RunArticle {
  workflowId: string;
  status: string;
  brief: Record<string, unknown> | null;
  article: {
    title: string | null;
    slug: string | null;
    category: string | null;
    tags: string[];
    markdown: string;
    seo: Record<string, unknown>;
    reviewState: string;
    gatePassed: boolean | null;
  } | null;
  quality: { passed: boolean; violations: Violation[] } | null;
}

export interface QueueState {
  running: number;
  waiting: number;
  concurrency: number;
  maxQueued: number;
  active: string[];
}

/** The body of `POST /runs`: a topic plus the optional brief fields. */
export interface StartRunBody {
  topic: string;
  force?: boolean;
  language?: string;
  audience?: string;
  tone?: string;
  targetKeyword?: string;
  secondaryKeywords?: string[];
  minWords?: number;
  maxWords?: number;
  notes?: string;
  sources?: string[];
}

export type CandidateStatus = "new" | "accepted" | "dropped" | "used";

export interface Candidate {
  id: string;
  title: string;
  url: string;
  source: string;
  summary: string | null;
  publishedAt: string | null;
  collectedAt: string;
  score: number;
  breakdown: Record<string, number>;
  motivation: string;
  status: CandidateStatus;
  brief: Record<string, unknown> | null;
  decidedBy: string | null;
  decisionNote: string | null;
  decidedAt: string | null;
  workflowId: string | null;
  enrichment: {
    angle: string;
    workingTitle: string;
    targetKeyword: string;
    motivation: string;
  } | null;
}

export interface CollectReport {
  sources: Array<{
    name: string;
    url: string;
    status: "ok" | "failed";
    count?: number;
    error?: { code: string; message: string };
  }>;
  counts: {
    created: number;
    refreshed: number;
    unchanged: number;
    skipped: number;
    autoAccepted?: number;
  };
}

export interface SchedulerRun {
  startedAt: string;
  finishedAt: string;
  status: string;
  reason: string | null;
  detail: string | null;
  candidateId: string | null;
  workflowId: string | null;
  runStatus: string | null;
  collected: Record<string, number> | null;
}

export interface SchedulerStatus {
  recentRuns: SchedulerRun[];
  last24h: { runs: number; costUsd: number };
  limits: {
    maxRunsPerDay: number | null;
    maxCostPerDay: number | null;
    allowedWindow: string | null;
    insideWindow: boolean;
  };
  blockedBy: { reason: string; detail: string } | null;
  acceptedWaiting: number;
}

/** Brief fields without the topic: what a candidate stores, or overrides when generating. */
export type BriefFields = Omit<StartRunBody, "topic" | "force">;

export interface VersionInfo {
  name: string;
  version: string;
}

/** An answer of the API that was not 2xx, with its stable `code` (`unauthorized`, `queue_full`...). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface ApiClientOptions {
  /** Where the API lives; the dashboard is served by the same server, so "" (same origin). */
  baseUrl?: string;
  /** The API key to send; read on every request so a new key applies at once. */
  getKey: () => string | undefined;
  fetch?: typeof fetch;
}

export type ApiClient = ReturnType<typeof createApiClient>;

export function createApiClient(options: ApiClientOptions) {
  const baseUrl = options.baseUrl ?? "";
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const key = options.getKey();
    const headers: Record<string, string> = { accept: "application/json" };
    if (key) headers.authorization = `Bearer ${key}`;
    if (body !== undefined) headers["content-type"] = "application/json";

    let response: Response;
    try {
      response = await doFetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store"
      });
    } catch (error) {
      throw new ApiError(
        0,
        "network",
        `The server did not answer: ${error instanceof Error ? error.message : String(error)}`
      );
    }

    const text = await response.text();
    let data: unknown = undefined;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = undefined;
      }
    }
    if (!response.ok) {
      const payload = (data ?? {}) as { error?: unknown; code?: unknown; message?: unknown };
      const message =
        typeof payload.error === "string"
          ? payload.error
          : typeof payload.message === "string"
            ? payload.message
            : `Request failed with status ${response.status}`;
      const code = typeof payload.code === "string" ? payload.code : `http_${response.status}`;
      throw new ApiError(response.status, code, message);
    }
    return data as T;
  }

  const id = (value: string) => encodeURIComponent(value);

  return {
    request,
    version: () => request<VersionInfo>("GET", "/version"),
    /** The key generated at this server start, once, to a client on the same machine; null otherwise. */
    async firstRunKey(): Promise<string | null> {
      try {
        const result = await request<{ apiKey: string }>("GET", "/setup/api-key");
        return result.apiKey;
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    listRuns: (limit = 50) =>
      request<{ runs: RunSummary[] }>("GET", `/runs?limit=${limit}`).then((result) => result.runs),
    getRun: (workflowId: string) => request<RunDetails>("GET", `/runs/${id(workflowId)}`),
    getRunArticle: (workflowId: string) =>
      request<RunArticle>("GET", `/runs/${id(workflowId)}/article`),
    queue: () => request<QueueState>("GET", "/runs/queue"),
    startRun: (body: StartRunBody) =>
      request<{ workflowId: string; status: string }>("POST", "/runs", body),
    resume: (workflowId: string, force = false) =>
      request<{ workflowId: string }>(
        "POST",
        `/runs/${id(workflowId)}/resume`,
        force ? { force } : {}
      ),
    approve: (workflowId: string, overrideReason?: string) =>
      request<{ workflowId: string; title: string; slug: string; status: string }>(
        "POST",
        `/runs/${id(workflowId)}/approve`,
        { approvedBy: "dashboard", ...(overrideReason ? { overrideReason } : {}) }
      ),
    reject: (workflowId: string, reason: string) =>
      request<{ workflowId: string; status: string }>("POST", `/runs/${id(workflowId)}/reject`, {
        reason,
        rejectedBy: "dashboard"
      }),
    listTopics: (status?: CandidateStatus, limit = 200) =>
      request<{ candidates: Candidate[] }>(
        "GET",
        `/topics?limit=${limit}${status ? `&status=${status}` : ""}`
      ).then((result) => result.candidates),
    collectTopics: () => request<CollectReport>("POST", "/topics/collect"),
    acceptTopic: (candidateId: string, brief?: BriefFields, useEnrichment = false) =>
      request<Candidate>("POST", `/topics/${id(candidateId)}/accept`, {
        acceptedBy: "dashboard",
        ...(brief && Object.keys(brief).length > 0 ? { brief } : {}),
        ...(useEnrichment ? { useEnrichment } : {})
      }),
    dropTopic: (candidateId: string, reason?: string) =>
      request<Candidate>("POST", `/topics/${id(candidateId)}/drop`, {
        droppedBy: "dashboard",
        ...(reason ? { reason } : {})
      }),
    enrichTopic: (candidateId: string) =>
      request<Candidate>("POST", `/topics/${id(candidateId)}/enrich`),
    generateTopic: (candidateId: string, overrides: BriefFields = {}, force = false) =>
      request<{ workflowId: string; candidateId: string }>(
        "POST",
        `/topics/${id(candidateId)}/generate`,
        { ...overrides, ...(force ? { force } : {}) }
      ),
    scheduleStatus: () => request<SchedulerStatus>("GET", "/schedule/status"),
    revise: (workflowId: string, feedback: string) =>
      request<{ workflowId: string }>("POST", `/runs/${id(workflowId)}/revise`, {
        feedback,
        revisedBy: "dashboard"
      })
  };
}
