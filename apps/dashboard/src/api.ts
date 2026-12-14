// The dashboard's only way to the system: the HTTP API of @openblog/server (ADR-051).
// No database, provider or publisher code is reachable from here.

export interface SessionState {
  authenticated: boolean;
  /** The server has a password: sign in. Otherwise it waits for the setup code. */
  claimed: boolean;
  setupCompleted: boolean;
}

export interface Preset {
  id: "economy" | "balanced" | "quality";
  label: string;
  description: string;
  models: Record<
    "OPENROUTER_MODEL" | "OPENBLOG_MODEL_WRITER" | "OPENBLOG_MODEL_EDITOR",
    string
  > | null;
  costPerArticle: number | null;
  costPerMonth: number | null;
}

export interface TrialResult {
  status: string;
  topic: string;
  title: string | null;
  markdown: string | null;
  metaDescription: string | null;
  category: string | null;
  tags: string[];
  violations: Array<{ code: string; severity: string; message: string }>;
  totalTokens: number;
  costUsd: number;
  durationMs: number;
  error?: { code: string; message: string };
}

export type TrialJob =
  | { status: "running"; topic: string; startedAt: string }
  | { status: "done"; topic: string; startedAt: string; result: TrialResult };

export interface ProfileSubject {
  name: string;
  subtopics: string[];
  keywords: string[];
  questions: string[];
  angles: string[];
}

export interface ProfileRecord {
  version: number;
  profile: { subjects: ProfileSubject[]; audience: string; tone: string; styleHints: string[] };
  model: string | null;
  usage: { totalTokens: number; costUsd: number };
  reason: string;
  createdAt: string;
}

/** A source the agent found by itself (ADR-061). */
export interface ManagedSource {
  url: string;
  kind: "feed" | "site";
  name: string;
  site: string;
  subject: string | null;
  status: "active" | "dropped" | "rejected";
  entries: number;
  reason: string | null;
  lastOkAt: string | null;
}

/** `GET /topics/sources`. */
export interface TopicSources {
  automatic: boolean;
  file: { path: string; sources?: Array<{ name: string; url: string }>; error?: string } | null;
  managed: ManagedSource[];
}

/** `GET /profile`: the editorial profile and whether it matches the settings (ADR-060). */
/** One article of the publishing calendar (ADR-067). */
export interface CalendarEntryPayload {
  workflowId: string;
  title: string | null;
  news: boolean;
  newsDate?: string | null;
  readyAt?: string;
  slotAt?: string | null;
  status: string;
  link: string | null;
  detail?: string | null;
}

/** `GET /stats` (ADR-068). */
export interface StatsPayload {
  tracker: { enabled: boolean; pixelBase: string | null };
  searchConsole: {
    enabled: boolean;
    site: string | null;
    lastFetch: { at: string; rows: number; error: string | null } | null;
  };
  periodDays: number;
  articles: Array<{
    workflowId: string;
    title: string | null;
    url: string | null;
    subject: string | null;
    articleType: string | null;
    publishedAt: string;
    views: number;
    byReferrer: Record<string, number>;
    clicks: number;
    impressions: number;
    rate: number;
  }>;
  weights: {
    computedAt: string;
    articles: number;
    subjects: Record<string, { weight: number; articles: number }>;
    types: Record<string, { weight: number; articles: number }>;
  } | null;
  opportunities: Array<{ query: string; impressions: number; clicks: number; position: number }>;
}

/** `GET /calendar`. */
export interface CalendarPayload {
  active: boolean;
  buffer: { size: number; ready: number };
  timezone: string;
  slots: Array<{ at: string; entry: CalendarEntryPayload | null }>;
  ready: CalendarEntryPayload[];
  recent: CalendarEntryPayload[];
}

export interface ProfilePayload {
  state: "current" | "no_subjects" | "missing" | "settings_changed" | "expired";
  subjects: string[];
  excluded: string[];
  language: string;
  lastFailure: { at: string; error: string } | null;
  profile: ProfileRecord | null;
}

export interface Overview {
  setupCompleted: boolean;
  autopilot: {
    enabled: boolean;
    unattended: boolean;
    intervalMinutes: number;
    policy: string;
    /** Paused by its self-protection; it resumes by itself when the probe succeeds. */
    pause: {
      reason: string;
      detail: string;
      since: string;
      needsUser: boolean;
      lastProbeError: string | null;
    } | null;
  };
  rhythm: {
    postsPerWeek: number | null;
    publishDays: string[] | null;
    publishTime: string | null;
    timezone: string;
    nextSlot: string | null;
  } | null;
  month: { costUsd: number; cap: number | null } | null;
  blockedBy: { reason: string; detail: string } | null;
  lastCall: {
    status: string;
    reason: string | null;
    detail: string | null;
    startedAt: string;
  } | null;
  acceptedWaiting: number;
  /** Scheduler calls in which the autopilot decided something, newest first. */
  autopilotActivity: Array<{ at: string; detail: string | null }>;
  recentRuns: Array<{
    workflowId: string;
    topic: string;
    status: string;
    createdAt: string;
    costUsd: number;
  }>;
  problems: string[];
}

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
  /** The article type of the brief (ADR-063); null without one. */
  articleType: string | null;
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
  action: "reject" | "revise" | "resume" | "discard" | "unpublish";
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
  /** The claim check (ADR-064); null without sources or with the check off. */
  verification?: Verification | null;
  /** The cover image (ADR-066); null when none was chosen or covers are off. */
  cover?: Cover | null;
}

export interface Cover {
  kind: "stock" | "generated";
  source: string;
  url: string | null;
  alt: string;
  title: string | null;
  pageUrl: string | null;
  creator: string | null;
  creatorUrl: string | null;
  license: string | null;
  licenseLabel: string | null;
  licenseUrl: string | null;
  site: string | null;
  model: string | null;
  query: string | null;
  prompt: string | null;
  relevance: number | null;
  costUsd: number;
  stored: boolean;
}

export interface CheckedClaim {
  claim: string;
  verdict: "supported" | "unsupported" | "contradicted";
  source: number | null;
  url: string | null;
  excerpt: string | null;
}

export interface Verification {
  checkedAt: string;
  checked: number;
  sources: number;
  claims: CheckedClaim[];
  corrected: CheckedClaim[];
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
  articleType?: string;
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
  /** The profile subject it was found for (automatic sources). */
  subject?: string | null;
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

export type SettingSource = "env" | "stored" | "default";

export interface SettingField {
  key: string;
  group: string;
  kind: "bootstrap" | "runtime" | "credential";
  type: "string" | "number" | "boolean" | "enum" | "list";
  options?: string[];
  default?: string;
  description: string;
  source: SettingSource;
  locked: boolean;
  secret: boolean;
  /** Effective value as text; null for credentials and unset optionals. */
  value: string | null;
  /** The value in the active stored version, if any. */
  stored: string | null;
  set: boolean;
}

export interface SettingsPayload {
  version: number | null;
  groups: Array<{ id: string; label: string }>;
  fields: SettingField[];
}

export interface SettingsVersion {
  id: number;
  createdAt: string;
  author: string;
  note: string | null;
  settings: Record<string, string>;
}

export interface ConnectionResult {
  ok: boolean;
  target: string;
  latencyMs: number;
  detail: string;
  model?: string;
  code?: string;
  samples?: string[];
  sources?: Array<{ name: string; url: string; status: string; count: number; error?: string }>;
}

export interface VersionInfo {
  name: string;
  version: string;
}

/** An answer of the API that was not 2xx, with its stable `code` (`unauthorized`, `queue_full`...). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** For `invalid_settings`: the message per refused setting. */
    readonly fields: Record<string, string> = {}
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface ApiClientOptions {
  /** Where the API lives; the dashboard is served by the same server, so "" (same origin). */
  baseUrl?: string;
  /**
   * An API key to send (scripts, tests). The dashboard itself signs in with a password and a
   * session cookie (ADR-056) and sends none.
   */
  getKey?: () => string | undefined;
  fetch?: typeof fetch;
}

export type ApiClient = ReturnType<typeof createApiClient>;

export function createApiClient(options: ApiClientOptions) {
  const baseUrl = options.baseUrl ?? "";
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const key = options.getKey?.();
    // Marks the call as the dashboard's: the server refuses state changes without it (CSRF).
    const headers: Record<string, string> = {
      accept: "application/json",
      "x-openblog-request": "1"
    };
    if (key) headers.authorization = `Bearer ${key}`;
    if (body !== undefined) headers["content-type"] = "application/json";

    let response: Response;
    try {
      response = await doFetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
        credentials: "same-origin"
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
      const payload = (data ?? {}) as {
        error?: unknown;
        code?: unknown;
        message?: unknown;
        fields?: unknown;
      };
      const message =
        typeof payload.error === "string"
          ? payload.error
          : typeof payload.message === "string"
            ? payload.message
            : `Request failed with status ${response.status}`;
      const code = typeof payload.code === "string" ? payload.code : `http_${response.status}`;
      const fields =
        payload.fields && typeof payload.fields === "object"
          ? (payload.fields as Record<string, string>)
          : {};
      throw new ApiError(response.status, code, message, fields);
    }
    return data as T;
  }

  const id = (value: string) => encodeURIComponent(value);

  return {
    request,
    version: () => request<VersionInfo>("GET", "/version"),
    /** Whether this browser is signed in, and whether the server has an owner yet. */
    session: () => request<SessionState>("GET", "/auth/session"),
    /** Sets the password with the setup code from the container log, and signs in. */
    claim: (code: string, password: string) =>
      request<SessionState>("POST", "/setup/claim", { code, password }),
    login: (password: string) => request<SessionState>("POST", "/auth/login", { password }),
    logout: () => request<{ authenticated: false }>("POST", "/auth/logout"),
    /** Marks the setup wizard as done; the home page becomes the status page. */
    completeSetup: () => request<SessionState>("POST", "/setup/complete"),
    presets: (perWeek: number) =>
      request<{ pricesAvailable: boolean; presets: Preset[] }>(
        "GET",
        `/setup/presets?perWeek=${perWeek}`
      ),
    startTrial: (topic?: string) =>
      request<{ jobId: string; topic: string }>("POST", "/setup/trial", topic ? { topic } : {}),
    trial: (jobId: string) => request<TrialJob>("GET", `/setup/trial/${id(jobId)}`),
    overview: () => request<Overview>("GET", "/overview"),
    profile: () => request<ProfilePayload>("GET", "/profile"),
    regenerateProfile: () => request<{ profile: ProfileRecord }>("POST", "/profile/regenerate"),
    topicSources: () => request<TopicSources>("GET", "/topics/sources"),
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
    calendar: () => request<CalendarPayload>("GET", "/calendar"),
    stats: () => request<StatsPayload>("GET", "/stats"),
    checkSearchConsole: () => request<ConnectionResult>("POST", "/stats/search-console/check"),
    getSettings: () => request<SettingsPayload>("GET", "/settings"),
    updateSettings: (changes: Record<string, string | null>, note?: string) =>
      request<SettingsVersion>("PUT", "/settings", { changes, ...(note ? { note } : {}) }),
    settingsHistory: (limit = 30) =>
      request<{ active: number | null; versions: SettingsVersion[] }>(
        "GET",
        `/settings/history?limit=${limit}`
      ),
    rollbackSettings: (version: number, note?: string) =>
      request<SettingsVersion>("POST", `/settings/rollback/${version}`, note ? { note } : {}),
    setSecret: (name: string, value: string) =>
      request<{ name: string; set: boolean }>("PUT", `/settings/secrets/${id(name)}`, { value }),
    clearSecret: (name: string) =>
      request<{ name: string; set: boolean }>("DELETE", `/settings/secrets/${id(name)}`),
    testProvider: (providerId: string) =>
      request<ConnectionResult>("POST", `/settings/test/provider/${id(providerId)}`),
    testPublisher: (publisherId: string) =>
      request<ConnectionResult>("POST", `/settings/test/publisher/${id(publisherId)}`),
    testSource: (source?: { type: "feed" | "sitemap"; url: string }) =>
      request<ConnectionResult>("POST", "/settings/test/source", source),
    testNotification: () => request<ConnectionResult>("POST", "/settings/test/notification"),
    revise: (workflowId: string, feedback: string) =>
      request<{ workflowId: string }>("POST", `/runs/${id(workflowId)}/revise`, {
        feedback,
        revisedBy: "dashboard"
      })
  };
}
