import path from "node:path";

import { languageCodeSchema, NOTIFY_EVENTS } from "@openblog/types";
import { z } from "zod";

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Text generation providers `OPENBLOG_PROVIDERS` can list. */
export const PROVIDER_IDS = ["openrouter", "openai-compatible", "ollama"] as const;

/**
 * Parses an env string as an explicit boolean. Only "true" and "false"
 * (case-insensitive) are accepted; anything else is a validation error, unlike
 * `z.coerce.boolean()` which turns "false" into `true`.
 */
export const envBoolean = (defaultValue: boolean) =>
  z
    .preprocess(
      (value) => (typeof value === "string" ? value.trim().toLowerCase() : value),
      z.enum(["true", "false"])
    )
    .transform((value) => value === "true")
    .default(String(defaultValue) as "true" | "false");

/** Treats empty strings (e.g. `FOO=` in a .env file) as unset. */
const optionalString = () =>
  z.preprocess((value) => (value === "" ? undefined : value), z.string().optional());

export const envSchema = z.object({
  OPENBLOG_APP_NAME: z.string().min(1).default("OpenBlogAgent"),
  OPENBLOG_ENV: z.enum(["development", "test", "production"]).default("development"),
  OPENBLOG_PORT: z.coerce.number().int().positive().default(3000),
  /** Address the server listens on. Loopback by default: other machines cannot reach it (ADR-047). */
  OPENBLOG_HOST: z.string().trim().min(1).default("127.0.0.1"),
  /** Comma-separated extra `Host` names the server answers (besides localhost, 127.0.0.1 and ::1). */
  OPENBLOG_ALLOWED_HOSTS: optionalString(),
  /** Directory for files the application keeps beside the database (the generated API key). Default: the database's directory. */
  OPENBLOG_DATA_DIR: optionalString(),
  /** Key (base64, 32 bytes) that encrypts stored credentials. Unset: `secret.key` in the data directory, generated once. */
  OPENBLOG_SECRETS_KEY: optionalString(), // secret
  OPENBLOG_LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  /** Human-readable log output (pino-pretty) instead of JSON lines; for development. */
  OPENBLOG_LOG_PRETTY: envBoolean(false),
  OPENBLOG_MEMORY_DB_PATH: optionalString(),

  /** Key clients send (`Authorization: Bearer <key>` or `X-API-Key`) to use the run endpoints of the server. */
  OPENBLOG_API_KEY: optionalString(), // secret
  /** Comma-separated origins allowed to call the server from a browser. Unset: no cross-origin access. */
  OPENBLOG_CORS_ORIGINS: optionalString(),
  /** Runs the server executes at the same time. */
  OPENBLOG_API_CONCURRENCY: z.coerce.number().int().positive().default(1),
  /** Runs that may wait for a free slot; further requests get 429. */
  OPENBLOG_API_QUEUE_SIZE: z.coerce.number().int().min(0).default(10),
  /** Minutes without activity after which a `started`/`running` run counts as abandoned (`interrupted`). */
  OPENBLOG_RUN_STALE_AFTER_MINUTES: z.coerce.number().int().positive().default(60),

  OPENROUTER_API_KEY: optionalString(), // secret
  OPENROUTER_MODEL: optionalString(),
  OPENROUTER_SITE_URL: optionalString(),
  OPENROUTER_SITE_NAME: optionalString(),
  OLLAMA_BASE_URL: optionalString(),
  OLLAMA_MODEL: optionalString(),
  /** Model of Ollama embeddings. Unset: `nomic-embed-text`. */
  OLLAMA_EMBEDDING_MODEL: optionalString(),
  /**
   * Providers tried in order, comma-separated: `openrouter`, `openai-compatible`, `ollama`. The next
   * one is used only when the current one is unavailable (ADR-050). An unconfigured one is skipped.
   */
  OPENBLOG_PROVIDERS: z
    .string()
    .trim()
    .default("openrouter,ollama")
    .transform((value) =>
      value
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean)
    )
    .pipe(z.array(z.enum(PROVIDER_IDS)).min(1, "list at least one provider"))
    .refine((ids) => new Set(ids).size === ids.length, "a provider is listed twice"),
  /** Base URL of an OpenAI-compatible API up to the version, e.g. https://api.openai.com/v1. Unset: provider skipped. */
  OPENAI_COMPATIBLE_BASE_URL: optionalString().pipe(
    z
      .string()
      .regex(/^https?:\/\/[^/]/i, "expected an http(s) URL")
      .optional()
  ),
  /** Bearer key of the OpenAI-compatible API; optional for local servers. */
  OPENAI_COMPATIBLE_API_KEY: optionalString(), // secret
  OPENAI_COMPATIBLE_MODEL: optionalString(),
  /** Model for embeddings on the same endpoint. Unset: `OPENAI_COMPATIBLE_MODEL`. */
  OPENAI_COMPATIBLE_EMBEDDING_MODEL: optionalString(),
  /** Extra headers as a JSON object of strings, e.g. `{"api-key":"..."}` for Azure OpenAI. */
  OPENAI_COMPATIBLE_HEADERS: optionalString().pipe(
    z
      .string()
      .transform((value, context) => {
        try {
          const parsed: unknown = JSON.parse(value);
          if (
            parsed &&
            typeof parsed === "object" &&
            !Array.isArray(parsed) &&
            Object.values(parsed).every((header) => typeof header === "string")
          ) {
            return parsed as Record<string, string>;
          }
        } catch {
          // reported below, without echoing the value
        }
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "expected a JSON object of strings"
        });
        return z.NEVER;
      })
      .optional()
  ), // secret

  OPENBLOG_DEFAULT_PUBLISHER: optionalString(),
  OPENBLOG_OUTPUT_DIR: z.string().default("output/articles"),
  /** Let the markdown publisher replace an existing file with the same slug. */
  OPENBLOG_MARKDOWN_OVERWRITE: envBoolean(false),
  OPENBLOG_WORDPRESS_ENDPOINT: optionalString(),
  OPENBLOG_WORDPRESS_USERNAME: optionalString(),
  OPENBLOG_WORDPRESS_APPLICATION_PASSWORD: optionalString(), // secret
  /**
   * When a generated article goes live. `draft` (default): sent to the target as a draft, live only
   * after `approve`. `publish_after_approval`: kept in the store, nothing sent until `approve`.
   * `publish_if_gate_passes`: published live as soon as the quality gate passes (risky).
   */
  OPENBLOG_PUBLICATION_POLICY: z
    .enum(["draft", "publish_after_approval", "publish_if_gate_passes"])
    .default("draft"),
  /** Default WordPress status for direct publisher use; the workflow sets it from the policy. */
  OPENBLOG_WORDPRESS_STATUS: z.enum(["draft", "publish"]).optional(),
  /** Ghost site URL, e.g. https://blog.example.com (the Admin API path is added). */
  OPENBLOG_GHOST_ENDPOINT: optionalString(),
  /** Ghost Admin API key `<id>:<secret>` of a custom integration. */
  OPENBLOG_GHOST_ADMIN_API_KEY: optionalString(), // secret
  /** Default Ghost status for direct publisher use; the workflow sets it from the policy. */
  OPENBLOG_GHOST_STATUS: z.enum(["draft", "publish"]).optional(),
  /** When a WordPress post with the same slug exists: update it or fail with `conflict`. */
  OPENBLOG_WORDPRESS_ON_EXISTING: z.enum(["update", "conflict"]).default("update"),
  OPENBLOG_TAXONOMY_PROVIDER: z.enum(["static", "wordpress"]).default("static"),
  /** Comma-separated category names offered to the classifier (static taxonomy). */
  OPENBLOG_TAXONOMY_CATEGORIES: optionalString(),
  /** Comma-separated tag names offered to the classifier (static taxonomy). */
  OPENBLOG_TAXONOMY_TAGS: optionalString(),
  /** JSON file `{ "categories": [...], "tags": [...] }`; the lists above override it. */
  OPENBLOG_TAXONOMY_FILE: optionalString(),
  OPENBLOG_TAXONOMY_ALLOW_CREATE: envBoolean(false),
  OPENBLOG_TAXONOMY_DEFAULT_CATEGORY: z.string().default("Uncategorized"),
  OPENBLOG_TAXONOMY_MAX_TAGS: z.coerce.number().int().positive().default(5),
  OPENBLOG_TAXONOMY_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(300),

  /** Generate a topic, slug or title that was already published (same as passing `--force` on every run). */
  OPENBLOG_ALLOW_DUPLICATES: envBoolean(false),
  /**
   * Provider of embeddings for semantic duplicates (ADR-054): `local` (default, the model shipped
   * in the image, computed on the CPU, ADR-055), `ollama`, `openai-compatible`, or `none`.
   */
  OPENBLOG_EMBEDDINGS_PROVIDER: z
    .enum(["local", "none", "ollama", "openai-compatible"])
    .default("local"),
  /**
   * Directory of the local embeddings model (ADR-055). The image sets it; from source the default
   * is `models/` of the checkout, filled by `npm run models:fetch`.
   */
  OPENBLOG_EMBEDDINGS_MODEL_DIR: optionalString(),
  /** Cosine similarity from which a stored article makes a new one a semantic duplicate. */
  OPENBLOG_DUPLICATE_SEMANTIC_THRESHOLD: z.coerce.number().gt(0).max(1).default(0.9),

  /** Stop a run that has used more than this many tokens (all steps and regenerations). Unset: no limit. */
  OPENBLOG_MAX_TOKENS_PER_RUN: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().positive().optional()
  ),
  /** Stop a run whose provider-reported cost exceeds this many USD. Unset: no limit. */
  OPENBLOG_MAX_COST_PER_RUN: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().positive().optional()
  ),

  /** Model per step (OpenRouter model id); unset: the provider's default model (`OPENROUTER_MODEL`). */
  OPENBLOG_MODEL_PLANNER: optionalString(),
  OPENBLOG_MODEL_WRITER: optionalString(),
  OPENBLOG_MODEL_EDITOR: optionalString(),
  OPENBLOG_MODEL_SEO: optionalString(),
  OPENBLOG_MODEL_CLASSIFICATION: optionalString(),
  OPENBLOG_MODEL_REVIEW: optionalString(),
  OPENBLOG_MODEL_RESEARCH: optionalString(),

  /** Allow the content fetcher to reach loopback, private, link-local and metadata addresses. Off: SSRF protection. */
  OPENBLOG_FETCH_ALLOW_PRIVATE: envBoolean(false),
  /** Comma-separated hostnames the content fetcher may contact. Unset: any public host. */
  OPENBLOG_FETCH_ALLOWED_HOSTS: optionalString(),
  OPENBLOG_FETCH_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
  OPENBLOG_FETCH_MAX_BYTES: z.coerce.number().int().positive().default(2000000),
  OPENBLOG_FETCH_MAX_REDIRECTS: z.coerce.number().int().min(0).default(5),
  /** `User-Agent` the content fetcher sends. Unset: `OpenBlogAgent/<version> (+repository URL)`. */
  OPENBLOG_FETCH_USER_AGENT: optionalString(),

  /** YAML/JSON file listing the feeds and sitemaps `research collect` reads. */
  OPENBLOG_RESEARCH_SOURCES_FILE: optionalString(),
  /** Ask the model for an article angle for new candidates when they are collected. One call each; off by default. */
  OPENBLOG_RESEARCH_ENRICH: envBoolean(false),
  /** With `OPENBLOG_RESEARCH_ENRICH`, how many of the best new candidates of a collection are enriched. */
  OPENBLOG_RESEARCH_ENRICH_LIMIT: z.coerce.number().int().min(0).default(5),
  /** Stop enriching in one invocation once the provider-reported cost (USD) reaches this. Unset: no limit. */
  OPENBLOG_RESEARCH_MAX_COST: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().positive().optional()
  ),

  /**
   * With subjects: find topics by itself on Wikipedia and in the feeds of sites it discovers and
   * keeps (ADR-061), besides the sources file. No key needed.
   */
  OPENBLOG_RESEARCH_AUTO_SOURCES: envBoolean(true),
  /** With fewer `new` candidates than this, the model proposes uncovered subtopics (at most daily; 0: never). */
  OPENBLOG_RESEARCH_MIN_FRESH: z.coerce.number().int().min(0).max(50).default(5),

  /** Candidates scoring at least this (0-100) are accepted without a human when collected. Unset: never. */
  OPENBLOG_RESEARCH_AUTO_ACCEPT_MIN_SCORE: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().min(0).max(100).optional()
  ),

  /** `schedule run-once` starts no run when this many runs were created in the last 24 hours. Unset: no limit. */
  OPENBLOG_SCHEDULE_MAX_RUNS_PER_DAY: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().min(0).optional()
  ),
  /** ... or when the steps finished in the last 24 hours cost this many USD. Unset: no limit. */
  OPENBLOG_SCHEDULE_MAX_COST_PER_DAY: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().min(0).optional()
  ),
  /** Local time window `HH:MM-HH:MM` (may cross midnight) in which `schedule run-once` may start a run. Unset: any time. */
  OPENBLOG_SCHEDULE_ALLOWED_WINDOW: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z
      .string()
      .regex(
        /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/,
        "must look like 08:00-20:00 (HH:MM-HH:MM)"
      )
      .refine((value) => value.split("-")[0] !== value.split("-")[1], "start and end must differ")
      .optional()
  ),
  /** Minutes after which the lock of a `schedule run-once` whose process died counts as stale. */
  OPENBLOG_SCHEDULE_LOCK_TTL_MINUTES: z.coerce.number().int().positive().default(120),
  /** Articles the scheduler starts per week at most (rolling 7 days). Unset: no weekly limit. */
  OPENBLOG_POSTS_PER_WEEK: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().min(1).max(21).optional()
  ),
  /** Days the scheduler starts an article on, e.g. `mon,wed,fri`; one article per day. Unset: any day. */
  OPENBLOG_PUBLISH_DAYS: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z
      .string()
      .transform((value) =>
        value
          .split(",")
          .map((day) => day.trim().toLowerCase())
          .filter(Boolean)
      )
      .pipe(z.array(z.enum(WEEKDAYS)).min(1, "list at least one day"))
      .optional()
  ),
  /** Time of day (`HH:MM`, in OPENBLOG_TIMEZONE) from which a publishing day's article is started. */
  OPENBLOG_PUBLISH_TIME: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "must look like 09:00 (HH:MM)")
      .optional()
  ),
  /** IANA time zone of the schedule (e.g. `Europe/Rome`); the wizard takes the browser's. Unset: the server's. */
  OPENBLOG_TIMEZONE: optionalString().refine(
    (value) => value === undefined || isTimeZone(value),
    "must be an IANA time zone such as Europe/Rome"
  ),
  /** The scheduler starts nothing once the steps of this calendar month cost this many USD. Unset: no limit. */
  OPENBLOG_MAX_COST_PER_MONTH: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().min(0).optional()
  ),
  /**
   * Publishing calendar (ADR-067): with the autopilot, `publish_if_gate_passes` and a rhythm, articles
   * go live on the rhythm's slots and this many ready ones are kept ahead. 0: no calendar.
   */
  OPENBLOG_CALENDAR_BUFFER: z.coerce.number().int().min(0).max(10).default(2),
  /** A news article waiting in the calendar older than this many days at its slot is discarded. */
  OPENBLOG_CALENDAR_NEWS_MAX_AGE_DAYS: z.coerce.number().int().min(1).max(30).default(3),
  /** News articles of the calendar go live when ready instead of at the next slot. */
  OPENBLOG_CALENDAR_NEWS_IMMEDIATE: envBoolean(false),
  /** The server runs `schedule run-once` by itself every interval (ADR-055). Off until set up. */
  OPENBLOG_SCHEDULER_ENABLED: envBoolean(false),
  /**
   * Unattended mode (ADR-058): the scheduler picks candidates itself, revises articles that fail the
   * checks, resumes failed runs and discards what it cannot fix, so nothing waits for a person. The
   * wizard's Start button turns it on. Off: candidates need accepting and runs need a person.
   */
  OPENBLOG_AUTOPILOT: envBoolean(false),
  /** With the autopilot: automatic revisions of an article that fails the checks before it is discarded. */
  OPENBLOG_AUTOPILOT_MAX_REVISIONS: z.coerce.number().int().min(0).max(5).default(2),
  /** With the autopilot: articles in a row on one subject before another subject must come next (ADR-062; 0: no limit). */
  OPENBLOG_SELECTION_MAX_SAME_SUBJECT: z.coerce.number().int().min(0).max(10).default(2),
  /** With the autopilot: consecutive failed runs after which it pauses itself until a probe succeeds (ADR-059). */
  OPENBLOG_AUTOPILOT_PAUSE_AFTER_FAILURES: z.coerce.number().int().min(1).max(20).default(3),
  /** Minutes between two calls of the server's scheduler. */
  OPENBLOG_SCHEDULE_INTERVAL_MINUTES: z.coerce.number().int().min(5).default(60),

  /** Webhook that is told when a run needs a person (Slack, Discord or any JSON endpoint). A secret: never logged. */
  OPENBLOG_NOTIFY_WEBHOOK_URL: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z
      .string()
      .url()
      .refine((value) => /^https?:\/\//i.test(value), "must be an http or https URL")
      .optional()
  ), // secret
  /** Comma-separated events sent to the webhook: awaiting_approval, needs_review, failed, budget_exceeded, published, duplicate, schedule_limit_reached, autopilot_attention. */
  OPENBLOG_NOTIFY_EVENTS: z
    .string()
    .default("awaiting_approval,needs_review,failed,budget_exceeded,autopilot_attention")
    .transform((value) =>
      value
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean)
    )
    .pipe(z.array(z.enum(NOTIFY_EVENTS))),
  /** Body of the notification: `generic` JSON, or a `slack` / `discord` message. */
  OPENBLOG_NOTIFY_FORMAT: z.enum(["generic", "slack", "discord"]).default("generic"),
  /** Public address of the server (`https://blog.example.com:3000`), used to link `GET /runs/{id}` in notifications. */
  OPENBLOG_NOTIFY_BASE_URL: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().url().optional()
  ),

  /** A source page that cannot be read: skip it and go on with the others instead of failing the run. */
  OPENBLOG_SOURCES_ALLOW_PARTIAL: envBoolean(false),
  /** Characters of text kept from one source page. */
  OPENBLOG_SOURCES_MAX_CHARS_PER_SOURCE: z.coerce.number().int().positive().default(6000),
  /** Characters of source text shared by all the pages of one run. */
  OPENBLOG_SOURCES_MAX_CHARS_TOTAL: z.coerce.number().int().positive().default(15000),
  /** Check every factual claim of a grounded article against its sources (ADR-064). */
  OPENBLOG_FACT_CHECK: envBoolean(true),
  /** Add the AI transparency note below every article (ADR-064). */
  OPENBLOG_AI_NOTE: envBoolean(true),
  /** Text of the AI transparency note instead of the built-in one, in the blog's language. */
  OPENBLOG_AI_NOTE_TEXT: optionalString().pipe(z.string().max(500).optional()),

  /**
   * How each article gets a cover image (ADR-066): `stock` photos, `ai` generation, `stock-then-ai`
   * (generate only when no photo fits; needs an image model) or `off`.
   */
  OPENBLOG_IMAGE_STRATEGY: z.enum(["off", "stock", "ai", "stock-then-ai"]).default("stock-then-ai"),
  /** Licenses a stock photo may have: `commercial-modification` (default), `commercial` or `any`. */
  OPENBLOG_IMAGE_LICENSES: z
    .enum(["commercial-modification", "commercial", "any"])
    .default("commercial-modification"),
  /** A stock photo less relevant to the article than this (0 to 1) is not used. */
  OPENBLOG_IMAGE_MIN_RELEVANCE: z.coerce.number().min(0).max(1).default(0.3),
  /** Pexels API key (free): Pexels photos are searched before Openverse. */
  OPENBLOG_PEXELS_API_KEY: optionalString(), // secret
  /** Unsplash access key (free): Unsplash photos are searched before Openverse (not for WordPress). */
  OPENBLOG_UNSPLASH_ACCESS_KEY: optionalString(), // secret
  /** Cloudflare account id for Workers AI image generation (FLUX.1 schnell). */
  OPENBLOG_CLOUDFLARE_ACCOUNT_ID: optionalString(),
  /** Cloudflare API token with the Workers AI permission. */
  OPENBLOG_CLOUDFLARE_API_TOKEN: optionalString(), // secret
  /** Base URL of an OpenAI-compatible images API (`/images/generations`), used when Cloudflare is not set. */
  OPENBLOG_IMAGE_API_BASE_URL: optionalString().pipe(z.string().url().optional()),
  /** Key of that images API. */
  OPENBLOG_IMAGE_API_KEY: optionalString(), // secret

  /**
   * Public address at which the container's tracker path `/t/` is reachable (ADR-068), e.g.
   * `https://stats.myblog.com`. Set: every new article carries an anonymous, cookieless pixel.
   */
  OPENBLOG_STATS_TRACKER_URL: optionalString().pipe(
    z
      .string()
      .url()
      .refine((value) => /^https?:\/\//i.test(value), "must be an http or https URL")
      .transform((value) => value.replace(/\/+$/, ""))
      .optional()
  ),
  /** The Search Console property: `sc-domain:myblog.com` or `https://myblog.com/`. */
  OPENBLOG_SEARCH_CONSOLE_SITE: optionalString(),
  /** JSON key of a Google service account with read access to that property. */
  OPENBLOG_SEARCH_CONSOLE_CREDENTIALS: optionalString(), // secret
  /** Image model of that API. */
  OPENBLOG_IMAGE_API_MODEL: optionalString(),
  /** USD one image of that API costs, counted in the run's cost (the API does not report it). */
  OPENBLOG_IMAGE_API_COST: z.coerce.number().min(0).default(0),

  /**
   * Related live articles the writer may link to (0: off). Only articles with a public address on
   * the same target are offered. Unset: 3 with the autopilot on, otherwise off (ADR-065).
   */
  OPENBLOG_INTERNAL_LINKS_MAX: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().min(0).max(10).optional()
  ),
  /** With embeddings, live articles less similar in meaning than this are not offered as links. */
  OPENBLOG_INTERNAL_LINKS_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.5),

  /**
   * What the blog is about, one subject per line or comma (set by the setup wizard). The agent
   * builds its editorial profile and finds topics from them (ADR-057).
   */
  OPENBLOG_SUBJECTS: optionalString().pipe(z.string().max(2000).optional()),
  /** Subjects the blog never writes about, same format. */
  OPENBLOG_EXCLUDED_SUBJECTS: optionalString().pipe(z.string().max(2000).optional()),
  /** Default audience of every article (a brief's `audience` overrides it). */
  OPENBLOG_AUDIENCE: optionalString().pipe(z.string().max(200).optional()),
  /** Default tone of every article (a brief's `tone` overrides it). */
  OPENBLOG_TONE: optionalString().pipe(z.string().max(200).optional()),

  /** Language of the generated articles (e.g. `en`, `it`); a brief's `language` overrides it. */
  OPENBLOG_CONTENT_LANGUAGE: z.preprocess(
    (value) => (value === "" ? undefined : value),
    languageCodeSchema.default("en")
  ),

  /** Ask the model for a second, editorial opinion on articles that passed the gate. One extra call per run. */
  OPENBLOG_REVIEW_ENABLED: envBoolean(false),
  /** Articles whose overall review score (0 to 10) is below this are parked as `needs_review`. */
  OPENBLOG_REVIEW_MIN_SCORE: z.coerce.number().min(0).max(10).default(7),

  /** How many times a failing article is regenerated before it is parked as `needs_review`. */
  /** Directory with optional `planner.md`, `writer.md`, `editor.md`, `seo.md`, `classification.md` and `review.md` replacing the instructions of each agent's prompt. */
  OPENBLOG_PROMPTS_DIR: optionalString(),

  OPENBLOG_QUALITY_MAX_ATTEMPTS: z.coerce.number().int().min(0).default(2),
  OPENBLOG_QUALITY_MIN_WORDS: z.coerce.number().int().positive().default(1000),
  OPENBLOG_QUALITY_MAX_WORDS: z.coerce.number().int().positive().default(2200),
  OPENBLOG_QUALITY_MIN_H2: z.coerce.number().int().min(0).default(3),
  OPENBLOG_QUALITY_MIN_OUTLINE_COVERAGE: z.coerce.number().min(0).max(1).default(0.6),
  OPENBLOG_QUALITY_MIN_EDIT_RATIO: z.coerce.number().positive().default(0.7),
  OPENBLOG_QUALITY_MAX_EDIT_RATIO: z.coerce.number().positive().default(1.3),
  /** With a target keyword: the keyword's share of the article's words must stay within this range (fractions, 0.01 = 1%). */
  OPENBLOG_QUALITY_KEYWORD_MIN_DENSITY: z.coerce.number().min(0).max(1).default(0.005),
  OPENBLOG_QUALITY_KEYWORD_MAX_DENSITY: z.coerce.number().min(0).max(1).default(0.03)
});

export type EnvSchema = z.infer<typeof envSchema>;

/** Default SQLite file when `OPENBLOG_MEMORY_DB_PATH` is unset (relative to the working directory). */
export const DEFAULT_MEMORY_DB_PATH = "data/openblog-memory.db";

/** `OPENBLOG_DATA_DIR`, else the directory of the database, as an absolute path. */
export const resolveDataDir = (
  config: Pick<EnvSchema, "OPENBLOG_DATA_DIR" | "OPENBLOG_MEMORY_DB_PATH">
): string =>
  path.resolve(
    config.OPENBLOG_DATA_DIR ??
      path.dirname(config.OPENBLOG_MEMORY_DB_PATH ?? DEFAULT_MEMORY_DB_PATH)
  );

/** The `Host` names the server answers: loopback names plus `OPENBLOG_ALLOWED_HOSTS`. */
export const allowedHostNames = (config: Pick<EnvSchema, "OPENBLOG_ALLOWED_HOSTS">): string[] => [
  "localhost",
  "127.0.0.1",
  "::1",
  ...(config.OPENBLOG_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((host) =>
      host
        .trim()
        .toLowerCase()
        .replace(/^\[|\]$/g, "")
    )
    .filter(Boolean)
];

/** Variables holding credentials. Their values must never be logged or echoed. */
export const SECRET_ENV_KEYS = [
  "OPENROUTER_API_KEY",
  "OPENAI_COMPATIBLE_API_KEY",
  "OPENAI_COMPATIBLE_HEADERS",
  "OPENBLOG_API_KEY",
  "OPENBLOG_SECRETS_KEY",
  "OPENBLOG_GHOST_ADMIN_API_KEY",
  "OPENBLOG_NOTIFY_WEBHOOK_URL",
  "OPENBLOG_WORDPRESS_APPLICATION_PASSWORD",
  "OPENBLOG_PEXELS_API_KEY",
  "OPENBLOG_UNSPLASH_ACCESS_KEY",
  "OPENBLOG_CLOUDFLARE_API_TOKEN",
  "OPENBLOG_IMAGE_API_KEY",
  "OPENBLOG_SEARCH_CONSOLE_CREDENTIALS"
] as const satisfies readonly (keyof EnvSchema)[];
