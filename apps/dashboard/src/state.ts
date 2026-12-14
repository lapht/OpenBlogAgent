// Pure logic of the dashboard: what a run allows, the brief form, formatting, polling and the
// stored key. Nothing here touches the DOM, so it is tested in Node.

import type {
  BriefFields,
  Candidate,
  CandidateStatus,
  RunArticle,
  RunSummary,
  SettingField,
  SettingsVersion,
  StartRunBody
} from "./api.js";

/** Statuses of a run that is queued or executing: the view polls until it leaves them. */
export const ACTIVE_STATUSES = new Set(["started", "running"]);
/** Statuses with a stored article waiting for a human decision. */
export const REVIEW_STATUSES = new Set(["needs_review", "awaiting_approval"]);

export const isActive = (status: string): boolean => ACTIVE_STATUSES.has(status);

export interface RunActions {
  resume: boolean;
  approve: boolean;
  /** Approving needs a reason: the article did not pass the quality gate. */
  approveNeedsOverride: boolean;
  reject: boolean;
  revise: boolean;
}

/**
 * The actions the server accepts for a run in this state, so the view offers only those. The
 * server still checks every one; this keeps the buttons honest, not the rules.
 */
export function availableActions(
  run: Pick<RunSummary, "status">,
  article: RunArticle | null,
  inFlight = false
): RunActions {
  const busy = inFlight || isActive(run.status);
  const reviewable = !busy && REVIEW_STATUSES.has(run.status);
  const stored = article?.article;
  return {
    resume: !busy && !["published", "rejected", "discarded"].includes(run.status),
    approve: reviewable && Boolean(stored),
    approveNeedsOverride: Boolean(stored) && stored!.gatePassed !== true,
    reject: reviewable,
    revise: reviewable
  };
}

export type BriefFormValues = Partial<
  Record<
    | "topic"
    | "language"
    | "audience"
    | "tone"
    | "targetKeyword"
    | "secondaryKeywords"
    | "minWords"
    | "maxWords"
    | "notes"
    | "sources"
    | "articleType",
    string
  >
> & { force?: boolean };

/** The built-in article types (ADR-063), as the brief form offers them; blank lets the agent choose. */
export const ARTICLE_TYPE_OPTIONS: ReadonlyArray<[string, string]> = [
  ["news", "News"],
  ["tutorial", "Tutorial"],
  ["guide", "Evergreen guide"],
  ["comparison", "Comparison"],
  ["list", "List"],
  ["analysis", "Analysis"]
];

/** How a run's article type is shown: its label, or the raw value when unknown. */
export const articleTypeLabel = (type: string | null | undefined): string | null =>
  type ? (ARTICLE_TYPE_OPTIONS.find(([value]) => value === type)?.[1] ?? type) : null;

export type BriefFormResult =
  | { ok: true; body: StartRunBody }
  | { ok: false; errors: Partial<Record<keyof BriefFormValues, string>> };

const trimmed = (value: string | undefined): string | undefined => {
  const text = value?.trim();
  return text ? text : undefined;
};

/**
 * Turns the new-run form into the body of `POST /runs`. Checks what the form can check (the
 * server validates again and its message is shown for anything else); blank fields are left out
 * so the configured defaults apply.
 */
export function parseBriefForm(values: BriefFormValues): BriefFormResult {
  const topic = trimmed(values.topic);
  const fields = parseBriefFields(values);
  const errors = fields.ok ? {} : { ...fields.errors };
  if (!topic) errors.topic = "A topic is required";
  else if (topic.length > 500) errors.topic = "At most 500 characters";
  if (!fields.ok || Object.keys(errors).length > 0) return { ok: false, errors };
  const body: StartRunBody = { topic: topic!, ...fields.brief };
  if (values.force) body.force = true;
  return { ok: true, body };
}

export type BriefFieldsResult =
  | { ok: true; brief: BriefFields }
  | { ok: false; errors: Partial<Record<keyof BriefFormValues, string>> };

/**
 * The brief fields of a form, without the topic: a run's brief, the brief stored when a
 * candidate is accepted, or the overrides of "generate now". Blank fields are left out.
 */
export function parseBriefFields(values: BriefFormValues): BriefFieldsResult {
  const errors: Partial<Record<keyof BriefFormValues, string>> = {};

  const language = trimmed(values.language);
  if (language && !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(language)) {
    errors.language = "A language code such as en or it";
  }

  const words = (field: "minWords" | "maxWords"): number | undefined => {
    const raw = trimmed(values[field]);
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > 20000) {
      errors[field] = "A whole number between 1 and 20000";
      return undefined;
    }
    return value;
  };
  const minWords = words("minWords");
  const maxWords = words("maxWords");
  if (minWords !== undefined && maxWords !== undefined && maxWords < minWords) {
    errors.maxWords = "Must not be smaller than the minimum";
  }

  const secondaryKeywords = (values.secondaryKeywords ?? "")
    .split(",")
    .map((keyword) => keyword.trim())
    .filter(Boolean);
  if (secondaryKeywords.length > 20) errors.secondaryKeywords = "At most 20 keywords";

  const sources = (values.sources ?? "")
    .split(/\s+/)
    .map((source) => source.trim())
    .filter(Boolean);
  if (sources.length > 5) errors.sources = "At most 5 pages";
  else if (sources.some((source) => !/^https?:\/\/\S+$/i.test(source))) {
    errors.sources = "One http(s) address per line";
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const optional = {
    language,
    audience: trimmed(values.audience),
    tone: trimmed(values.tone),
    targetKeyword: trimmed(values.targetKeyword),
    notes: trimmed(values.notes),
    articleType: trimmed(values.articleType)
  };
  const brief: BriefFields = {};
  for (const [key, value] of Object.entries(optional)) {
    if (value !== undefined) (brief as Record<string, unknown>)[key] = value;
  }
  if (secondaryKeywords.length > 0) brief.secondaryKeywords = secondaryKeywords;
  if (minWords !== undefined) brief.minWords = minWords;
  if (maxWords !== undefined) brief.maxWords = maxWords;
  if (sources.length > 0) brief.sources = sources;
  return { ok: true, brief };
}

/** A stored brief as form values, to edit it. */
export function briefToFormValues(
  brief: Record<string, unknown> | null | undefined
): BriefFormValues {
  if (!brief) return {};
  const values: BriefFormValues = {};
  for (const key of [
    "language",
    "audience",
    "tone",
    "targetKeyword",
    "notes",
    "articleType"
  ] as const) {
    if (typeof brief[key] === "string") values[key] = brief[key] as string;
  }
  for (const key of ["minWords", "maxWords"] as const) {
    if (typeof brief[key] === "number") values[key] = String(brief[key]);
  }
  if (Array.isArray(brief.secondaryKeywords))
    values.secondaryKeywords = brief.secondaryKeywords.join(", ");
  if (Array.isArray(brief.sources)) values.sources = brief.sources.join("\n");
  return values;
}

export interface TopicActions {
  accept: boolean;
  drop: boolean;
  enrich: boolean;
  generate: boolean;
}

/** What the backlog accepts for a candidate in this status (the server checks again). */
export function topicActions(candidate: Pick<Candidate, "status">): TopicActions {
  const open = candidate.status === "new" || candidate.status === "accepted";
  return {
    accept: candidate.status !== "used",
    drop: open,
    enrich: open,
    generate: open
  };
}

export interface TopicFilter {
  status?: CandidateStatus;
  source?: string;
  minScore?: number;
}

/** Candidates matching the filter, best score first (the order the scheduler picks them in). */
export function filterCandidates(candidates: Candidate[], filter: TopicFilter): Candidate[] {
  return candidates
    .filter((candidate) => !filter.status || candidate.status === filter.status)
    .filter((candidate) => !filter.source || candidate.source === filter.source)
    .filter((candidate) => filter.minScore === undefined || candidate.score >= filter.minScore)
    .sort((a, b) => b.score - a.score);
}

/** The sources present in a list, for the filter. */
export const candidateSources = (candidates: Candidate[]): string[] =>
  [...new Set(candidates.map((candidate) => candidate.source))].sort();

export const formatCost = (usd: number | undefined | null): string =>
  !usd ? "–" : usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;

export const formatTokens = (tokens: number | undefined | null): string =>
  !tokens ? "–" : tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens);

export function formatDuration(startedAt: string, completedAt: string | null | undefined): string {
  if (!completedAt) return "–";
  const ms = Date.parse(completedAt) - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return "–";
  if (ms < 1000) return `${ms} ms`;
  const seconds = ms / 1000;
  return seconds < 60
    ? `${seconds.toFixed(1)} s`
    : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;
}

/** "3 min ago", "2 h ago", or the date for anything older than a day. */
export function formatRelative(iso: string, now: Date = new Date()): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return iso;
  const seconds = Math.round((now.getTime() - time) / 1000);
  if (seconds < 45) return "just now";
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  return new Date(time).toISOString().slice(0, 10);
}

export const statusLabel = (status: string): string => status.replace(/_/g, " ");

/** Tone of a status badge: the CSS class suffix. */
export function statusTone(status: string): "ok" | "warn" | "bad" | "busy" | "muted" {
  if (status === "published") return "ok";
  if (REVIEW_STATUSES.has(status)) return "warn";
  if (isActive(status)) return "busy";
  if (["failed", "budget_exceeded", "interrupted"].includes(status)) return "bad";
  return "muted";
}

export interface Poller {
  stop(): void;
}

export interface PollerOptions {
  intervalMs: number;
  /** One round; return false to stop polling (the run settled). */
  tick: () => Promise<boolean>;
  onError?: (error: unknown) => void;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Calls `tick` every `intervalMs` until it returns false or `stop` is called. Rounds never
 * overlap: the next one is scheduled after the previous finished. An error keeps polling.
 */
export function startPoller(options: PollerOptions): Poller {
  const setTimer =
    options.setTimer ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
  const clearTimer =
    options.clearTimer ??
    ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let stopped = false;
  let handle: unknown;

  const schedule = (): void => {
    if (stopped) return;
    handle = setTimer(() => void round(), options.intervalMs);
  };
  const round = async (): Promise<void> => {
    if (stopped) return;
    let again = true;
    try {
      again = await options.tick();
    } catch (error) {
      options.onError?.(error);
    }
    if (again) schedule();
  };

  schedule();
  return {
    stop() {
      stopped = true;
      clearTimer(handle);
    }
  };
}

/** Storage that may throw (private windows, blocked site data). */
export interface BrowserStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SettingChange {
  key: string;
  /** What is stored now (null: nothing stored, the default or the environment applies). */
  from: string | null;
  /** What will be stored (null: remove the stored value). */
  to: string | null;
}

/**
 * The changes a save would write: edits that differ from what is stored. An empty edit removes
 * the stored value. Locked, bootstrap and credential fields are never part of a save.
 */
export function settingsDiff(
  fields: SettingField[],
  edits: Record<string, string>
): SettingChange[] {
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const changes: SettingChange[] = [];
  for (const [key, raw] of Object.entries(edits)) {
    const field = byKey.get(key);
    if (!field || field.locked || field.kind !== "runtime") continue;
    const to = raw.trim() === "" ? null : raw.trim();
    if (to !== field.stored) changes.push({ key, from: field.stored, to });
  }
  return changes.sort((a, b) => a.key.localeCompare(b.key));
}

/** The request body of a save: each change, `null` for a removal. */
export const changesBody = (changes: SettingChange[]): Record<string, string | null> =>
  Object.fromEntries(changes.map((change) => [change.key, change.to]));

/** What one stored version changed compared with the one before it (oldest has no previous). */
export function versionChanges(
  version: SettingsVersion,
  previous: SettingsVersion | undefined
): SettingChange[] {
  const before = previous?.settings ?? {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(version.settings)])].sort();
  return keys
    .filter((key) => before[key] !== version.settings[key])
    .map((key) => ({ key, from: before[key] ?? null, to: version.settings[key] ?? null }));
}

/** A setting's source in words, for the badge next to it. */
export function sourceLabel(field: Pick<SettingField, "kind" | "source" | "locked">): string {
  if (field.kind === "bootstrap") return field.source === "env" ? "environment" : "default";
  if (field.locked) return "set by environment";
  return field.source === "stored" ? "stored" : field.source === "env" ? "environment" : "default";
}

export type Route =
  | { name: "home" }
  | { name: "setup"; step?: string }
  | { name: "runs" }
  | { name: "new-run" }
  | { name: "run"; id: string }
  | { name: "topics" }
  | { name: "settings" }
  | { name: "blog" }
  | { name: "calendar" }
  | { name: "stats" }
  | { name: "not-found" };

/** Hash routes, so the server serves one page and any address reloads to the same view. */
export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, "") || "/";
  if (path === "/") return { name: "home" };
  if (path === "/runs") return { name: "runs" };
  const setup = /^\/setup(?:\/([a-z]+))?$/.exec(path);
  if (setup) return setup[1] ? { name: "setup", step: setup[1] } : { name: "setup" };
  if (path === "/runs/new") return { name: "new-run" };
  if (path === "/topics") return { name: "topics" };
  if (path === "/settings") return { name: "settings" };
  if (path === "/blog") return { name: "blog" };
  if (path === "/calendar") return { name: "calendar" };
  if (path === "/stats") return { name: "stats" };
  const run = /^\/runs\/([^/]+)$/.exec(path);
  if (run) return { name: "run", id: decodeURIComponent(run[1]!) };
  return { name: "not-found" };
}
