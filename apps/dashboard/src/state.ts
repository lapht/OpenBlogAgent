// Pure logic of the dashboard: what a run allows, the brief form, formatting, polling and the
// stored key. Nothing here touches the DOM, so it is tested in Node.

import type { RunArticle, RunSummary, StartRunBody } from "./api.js";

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
    resume: !busy && !["published", "rejected"].includes(run.status),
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
    | "sources",
    string
  >
> & { force?: boolean };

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
  const errors: Partial<Record<keyof BriefFormValues, string>> = {};
  const topic = trimmed(values.topic);
  if (!topic) errors.topic = "A topic is required";
  else if (topic.length > 500) errors.topic = "At most 500 characters";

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
    notes: trimmed(values.notes)
  };
  const body: StartRunBody = { topic: topic! };
  for (const [key, value] of Object.entries(optional)) {
    if (value !== undefined) (body as unknown as Record<string, unknown>)[key] = value;
  }
  if (secondaryKeywords.length > 0) body.secondaryKeywords = secondaryKeywords;
  if (minWords !== undefined) body.minWords = minWords;
  if (maxWords !== undefined) body.maxWords = maxWords;
  if (sources.length > 0) body.sources = sources;
  if (values.force) body.force = true;
  return { ok: true, body };
}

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
export interface KeyStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const KEY_NAME = "openblog.apiKey";

/** The API key, kept in this browser only; every access tolerates a storage that throws. */
export function createKeyStore(storage: KeyStorage | undefined) {
  let memory: string | undefined;
  return {
    get(): string | undefined {
      try {
        return storage?.getItem(KEY_NAME) ?? memory;
      } catch {
        return memory;
      }
    },
    set(value: string): void {
      memory = value;
      try {
        storage?.setItem(KEY_NAME, value);
      } catch {
        // kept in memory for this tab only
      }
    },
    clear(): void {
      memory = undefined;
      try {
        storage?.removeItem(KEY_NAME);
      } catch {
        // nothing stored
      }
    }
  };
}

export type Route =
  { name: "runs" } | { name: "new-run" } | { name: "run"; id: string } | { name: "not-found" };

/** Hash routes, so the server serves one page and any address reloads to the same view. */
export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, "") || "/";
  if (path === "/" || path === "/runs") return { name: "runs" };
  if (path === "/runs/new") return { name: "new-run" };
  const run = /^\/runs\/([^/]+)$/.exec(path);
  if (run) return { name: "run", id: decodeURIComponent(run[1]!) };
  return { name: "not-found" };
}
