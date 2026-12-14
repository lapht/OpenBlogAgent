// Generated once from docs/configuration.md; `npm run check:docs` keeps every setting covered.
import type { SettingKey } from "./settings";

/** Areas of the configuration view, in display order (ADR-053). */
export const SETTING_GROUPS = [
  {
    id: "providers",
    label: "Providers and models",
    keys: [
      "OPENBLOG_PROVIDERS",
      "OPENROUTER_API_KEY",
      "OPENROUTER_MODEL",
      "OPENROUTER_SITE_URL",
      "OPENROUTER_SITE_NAME",
      "OPENAI_COMPATIBLE_BASE_URL",
      "OPENAI_COMPATIBLE_API_KEY",
      "OPENAI_COMPATIBLE_MODEL",
      "OPENAI_COMPATIBLE_EMBEDDING_MODEL",
      "OPENAI_COMPATIBLE_HEADERS",
      "OLLAMA_BASE_URL",
      "OLLAMA_MODEL",
      "OLLAMA_EMBEDDING_MODEL",
      "OPENBLOG_EMBEDDINGS_PROVIDER",
      "OPENBLOG_EMBEDDINGS_MODEL_DIR",
      "OPENBLOG_MODEL_PLANNER",
      "OPENBLOG_MODEL_WRITER",
      "OPENBLOG_MODEL_EDITOR",
      "OPENBLOG_MODEL_SEO",
      "OPENBLOG_MODEL_CLASSIFICATION",
      "OPENBLOG_MODEL_REVIEW",
      "OPENBLOG_MODEL_RESEARCH"
    ]
  },
  {
    id: "publishing",
    label: "Publishing",
    keys: [
      "OPENBLOG_PUBLICATION_POLICY",
      "OPENBLOG_DEFAULT_PUBLISHER",
      "OPENBLOG_OUTPUT_DIR",
      "OPENBLOG_MARKDOWN_OVERWRITE",
      "OPENBLOG_WORDPRESS_ENDPOINT",
      "OPENBLOG_WORDPRESS_USERNAME",
      "OPENBLOG_WORDPRESS_APPLICATION_PASSWORD",
      "OPENBLOG_WORDPRESS_STATUS",
      "OPENBLOG_WORDPRESS_ON_EXISTING",
      "OPENBLOG_GHOST_ENDPOINT",
      "OPENBLOG_GHOST_ADMIN_API_KEY",
      "OPENBLOG_GHOST_STATUS",
      "OPENBLOG_ALLOW_DUPLICATES",
      "OPENBLOG_DUPLICATE_SEMANTIC_THRESHOLD",
      "OPENBLOG_INTERNAL_LINKS_MAX",
      "OPENBLOG_INTERNAL_LINKS_MIN_SIMILARITY"
    ]
  },
  {
    id: "quality",
    label: "Quality and review",
    keys: [
      "OPENBLOG_QUALITY_MAX_ATTEMPTS",
      "OPENBLOG_QUALITY_MIN_WORDS",
      "OPENBLOG_QUALITY_MAX_WORDS",
      "OPENBLOG_QUALITY_MIN_H2",
      "OPENBLOG_QUALITY_MIN_OUTLINE_COVERAGE",
      "OPENBLOG_QUALITY_MIN_EDIT_RATIO",
      "OPENBLOG_QUALITY_MAX_EDIT_RATIO",
      "OPENBLOG_QUALITY_KEYWORD_MIN_DENSITY",
      "OPENBLOG_QUALITY_KEYWORD_MAX_DENSITY",
      "OPENBLOG_REVIEW_ENABLED",
      "OPENBLOG_REVIEW_MIN_SCORE"
    ]
  },
  {
    id: "budgets",
    label: "Budgets",
    keys: ["OPENBLOG_MAX_TOKENS_PER_RUN", "OPENBLOG_MAX_COST_PER_RUN"]
  },
  {
    id: "taxonomy",
    label: "Taxonomy",
    keys: [
      "OPENBLOG_TAXONOMY_PROVIDER",
      "OPENBLOG_TAXONOMY_CATEGORIES",
      "OPENBLOG_TAXONOMY_TAGS",
      "OPENBLOG_TAXONOMY_FILE",
      "OPENBLOG_TAXONOMY_ALLOW_CREATE",
      "OPENBLOG_TAXONOMY_DEFAULT_CATEGORY",
      "OPENBLOG_TAXONOMY_MAX_TAGS",
      "OPENBLOG_TAXONOMY_CACHE_TTL_SECONDS"
    ]
  },
  {
    id: "language",
    label: "Your blog",
    keys: [
      "OPENBLOG_CONTENT_LANGUAGE",
      "OPENBLOG_SUBJECTS",
      "OPENBLOG_EXCLUDED_SUBJECTS",
      "OPENBLOG_AUDIENCE",
      "OPENBLOG_TONE"
    ]
  },
  {
    id: "research",
    label: "Research sources",
    keys: [
      "OPENBLOG_RESEARCH_SOURCES_FILE",
      "OPENBLOG_RESEARCH_AUTO_SOURCES",
      "OPENBLOG_RESEARCH_MIN_FRESH",
      "OPENBLOG_RESEARCH_ENRICH",
      "OPENBLOG_RESEARCH_ENRICH_LIMIT",
      "OPENBLOG_RESEARCH_MAX_COST",
      "OPENBLOG_RESEARCH_AUTO_ACCEPT_MIN_SCORE",
      "OPENBLOG_SOURCES_ALLOW_PARTIAL",
      "OPENBLOG_SOURCES_MAX_CHARS_PER_SOURCE",
      "OPENBLOG_SOURCES_MAX_CHARS_TOTAL",
      "OPENBLOG_FACT_CHECK",
      "OPENBLOG_AI_NOTE",
      "OPENBLOG_AI_NOTE_TEXT",
      "OPENBLOG_FETCH_ALLOW_PRIVATE",
      "OPENBLOG_FETCH_ALLOWED_HOSTS",
      "OPENBLOG_FETCH_TIMEOUT_MS",
      "OPENBLOG_FETCH_MAX_BYTES",
      "OPENBLOG_FETCH_MAX_REDIRECTS",
      "OPENBLOG_FETCH_USER_AGENT"
    ]
  },
  {
    id: "schedule",
    label: "Schedule",
    keys: [
      "OPENBLOG_SCHEDULE_MAX_RUNS_PER_DAY",
      "OPENBLOG_SCHEDULE_MAX_COST_PER_DAY",
      "OPENBLOG_SCHEDULE_ALLOWED_WINDOW",
      "OPENBLOG_SCHEDULE_LOCK_TTL_MINUTES",
      "OPENBLOG_SCHEDULER_ENABLED",
      "OPENBLOG_AUTOPILOT",
      "OPENBLOG_AUTOPILOT_MAX_REVISIONS",
      "OPENBLOG_AUTOPILOT_PAUSE_AFTER_FAILURES",
      "OPENBLOG_SELECTION_MAX_SAME_SUBJECT",
      "OPENBLOG_POSTS_PER_WEEK",
      "OPENBLOG_PUBLISH_DAYS",
      "OPENBLOG_PUBLISH_TIME",
      "OPENBLOG_TIMEZONE",
      "OPENBLOG_MAX_COST_PER_MONTH",
      "OPENBLOG_CALENDAR_BUFFER",
      "OPENBLOG_CALENDAR_NEWS_MAX_AGE_DAYS",
      "OPENBLOG_CALENDAR_NEWS_IMMEDIATE",
      "OPENBLOG_SCHEDULE_INTERVAL_MINUTES"
    ]
  },
  {
    id: "notifications",
    label: "Notifications",
    keys: [
      "OPENBLOG_NOTIFY_WEBHOOK_URL",
      "OPENBLOG_NOTIFY_EVENTS",
      "OPENBLOG_NOTIFY_FORMAT",
      "OPENBLOG_NOTIFY_BASE_URL"
    ]
  },
  {
    id: "images",
    label: "Cover images",
    keys: [
      "OPENBLOG_IMAGE_STRATEGY",
      "OPENBLOG_IMAGE_LICENSES",
      "OPENBLOG_IMAGE_MIN_RELEVANCE",
      "OPENBLOG_PEXELS_API_KEY",
      "OPENBLOG_UNSPLASH_ACCESS_KEY",
      "OPENBLOG_CLOUDFLARE_ACCOUNT_ID",
      "OPENBLOG_CLOUDFLARE_API_TOKEN",
      "OPENBLOG_IMAGE_API_BASE_URL",
      "OPENBLOG_IMAGE_API_KEY",
      "OPENBLOG_IMAGE_API_MODEL",
      "OPENBLOG_IMAGE_API_COST"
    ]
  },
  {
    id: "statistics",
    label: "Statistics",
    keys: [
      "OPENBLOG_STATS_TRACKER_URL",
      "OPENBLOG_SEARCH_CONSOLE_SITE",
      "OPENBLOG_SEARCH_CONSOLE_CREDENTIALS"
    ]
  },
  { id: "prompts", label: "Prompts", keys: ["OPENBLOG_PROMPTS_DIR"] },
  {
    id: "server",
    label: "Server (environment only)",
    keys: [
      "OPENBLOG_APP_NAME",
      "OPENBLOG_ENV",
      "OPENBLOG_HOST",
      "OPENBLOG_PORT",
      "OPENBLOG_ALLOWED_HOSTS",
      "OPENBLOG_CORS_ORIGINS",
      "OPENBLOG_API_KEY",
      "OPENBLOG_API_CONCURRENCY",
      "OPENBLOG_API_QUEUE_SIZE",
      "OPENBLOG_RUN_STALE_AFTER_MINUTES",
      "OPENBLOG_DATA_DIR",
      "OPENBLOG_MEMORY_DB_PATH",
      "OPENBLOG_SECRETS_KEY",
      "OPENBLOG_LOG_LEVEL",
      "OPENBLOG_LOG_PRETTY"
    ]
  }
] as const satisfies ReadonlyArray<{ id: string; label: string; keys: readonly SettingKey[] }>;

/** One line per setting, as docs/configuration.md describes it. */
export const SETTING_DESCRIPTIONS: Record<SettingKey, string> = {
  OPENBLOG_SECRETS_KEY: "Base64 32-byte key encrypting stored credentials (bootstrap)",
  OPENBLOG_APP_NAME: "Name reported by the server's /version",
  OPENBLOG_ENV: "development, test or production",
  OPENBLOG_PORT: "Port of the optional HTTP server",
  OPENBLOG_LOG_LEVEL: "fatal, error, warn, info, debug or trace",
  OPENBLOG_LOG_PRETTY:
    "Human-readable logs (pino-pretty) instead of JSON lines; logs always go to stderr",
  OPENBLOG_MEMORY_DB_PATH: "SQLite file holding runs, steps and articles; see Operations",
  OPENBLOG_DATA_DIR: "Files kept beside the database: the generated API key (api-key, mode 0600)",
  OPENROUTER_API_KEY: "OpenRouter API key (secret)",
  OPENROUTER_MODEL: "OpenRouter model",
  OPENROUTER_SITE_URL: "Optional HTTP-Referer header",
  OPENROUTER_SITE_NAME: "Optional X-Title header",
  OLLAMA_BASE_URL: "Ollama server (in Docker: the host's address)",
  OLLAMA_MODEL: "Ollama model",
  OLLAMA_EMBEDDING_MODEL: "Ollama embeddings model",
  OPENBLOG_EMBEDDINGS_PROVIDER:
    "Embeddings provider for semantic duplicates: local (default, shipped in the image, no key), ollama, openai-compatible, or none",
  OPENBLOG_EMBEDDINGS_MODEL_DIR:
    "Directory of the local embeddings model; the image sets it, from source `npm run models:fetch` fills models/",
  OPENBLOG_SUBJECTS:
    "What the blog is about, one subject per line or comma; the agent finds topics from them",
  OPENBLOG_EXCLUDED_SUBJECTS: "Subjects the blog never writes about, same format",
  OPENBLOG_AUDIENCE: "Default audience of every article (a brief's audience overrides it)",
  OPENBLOG_TONE: "Default tone of every article (a brief's tone overrides it)",
  OPENBLOG_POSTS_PER_WEEK: "Articles the scheduler starts per week at most (rolling 7 days)",
  OPENBLOG_PUBLISH_DAYS:
    "Days the scheduler starts an article on (mon,tue,wed,thu,fri,sat,sun), one per day",
  OPENBLOG_PUBLISH_TIME: "Time of day (HH:MM, in the schedule's time zone) from which it starts",
  OPENBLOG_TIMEZONE: "IANA time zone of the schedule, e.g. Europe/Rome; unset: the server's",
  OPENBLOG_MAX_COST_PER_MONTH:
    "The scheduler starts nothing once this calendar month's steps cost this many USD",
  OPENBLOG_CALENDAR_BUFFER:
    "With the autopilot publishing automatically and a rhythm: ready articles kept ahead of the calendar's slots (0: no calendar)",
  OPENBLOG_CALENDAR_NEWS_MAX_AGE_DAYS:
    "Days after which a news article waiting in the calendar is stale and discarded instead of published",
  OPENBLOG_CALENDAR_NEWS_IMMEDIATE:
    "News articles go live as soon as they are ready instead of at the next slot (they still use it up)",
  OPENBLOG_SCHEDULER_ENABLED:
    "The server runs the scheduler (schedule run-once with collection) by itself every interval",
  OPENBLOG_AUTOPILOT:
    "Unattended mode: picks candidates, revises, resumes and discards runs so nothing waits for a person",
  OPENBLOG_AUTOPILOT_MAX_REVISIONS:
    "Automatic revisions of an article that fails the checks before the autopilot discards it (0-5)",
  OPENBLOG_SELECTION_MAX_SAME_SUBJECT:
    "With the autopilot, articles in a row on one subject before another subject must come next (0: no limit)",
  OPENBLOG_AUTOPILOT_PAUSE_AFTER_FAILURES:
    "Consecutive failed runs after which the autopilot pauses itself until a probe succeeds",
  OPENBLOG_SCHEDULE_INTERVAL_MINUTES:
    "Minutes between two scheduler calls of the server (at least 5)",
  OPENBLOG_PROVIDERS:
    "Providers tried in order, comma-separated: openrouter, openai-compatible, ollama",
  OPENAI_COMPATIBLE_BASE_URL:
    "Base URL of an OpenAI-compatible API up to the version, e.g. https://api.openai.com/v1; unset: skipped",
  OPENAI_COMPATIBLE_API_KEY: "Bearer key (secret); local servers usually need none",
  OPENAI_COMPATIBLE_MODEL: "Chat model; required when the provider is used",
  OPENAI_COMPATIBLE_EMBEDDING_MODEL: "Embeddings model on the same endpoint",
  OPENAI_COMPATIBLE_HEADERS:
    'Extra headers as a JSON object of strings (secret), e.g. {"api-key":"..."} for Azure OpenAI',
  OPENBLOG_MODEL_PLANNER: "Model of the planner (outline)",
  OPENBLOG_MODEL_WRITER: "Model of the writer",
  OPENBLOG_MODEL_EDITOR: "Model of the editor",
  OPENBLOG_MODEL_SEO: "Model of the SEO agent",
  OPENBLOG_MODEL_CLASSIFICATION: "Model of the classification step",
  OPENBLOG_MODEL_REVIEW: "Model of the optional editorial review",
  OPENBLOG_MODEL_RESEARCH:
    "Model that builds the editorial profile and proposes angles for topic candidates",
  OPENBLOG_PUBLICATION_POLICY:
    "draft, publish_after_approval or publish_if_gate_passes; see Publishing",
  OPENBLOG_DEFAULT_PUBLISHER: "markdown, wordpress or ghost; --publisher overrides it per command",
  OPENBLOG_OUTPUT_DIR: "Where the Markdown publisher writes {slug}.md",
  OPENBLOG_MARKDOWN_OVERWRITE: "Let the Markdown publisher replace an existing file",
  OPENBLOG_WORDPRESS_ENDPOINT: "REST base URL ending in /wp-json/wp/v2",
  OPENBLOG_WORDPRESS_USERNAME: "WordPress user that owns the application password",
  OPENBLOG_WORDPRESS_APPLICATION_PASSWORD: "WordPress application password (secret)",
  OPENBLOG_WORDPRESS_STATUS:
    "Status for direct publisher use only; the workflow sets the status from the publication policy",
  OPENBLOG_GHOST_ENDPOINT:
    "Ghost site URL, e.g. https://blog.example.com; setting it registers the Ghost publisher",
  OPENBLOG_GHOST_ADMIN_API_KEY: "Admin API key <id>:<secret> of a custom integration (secret)",
  OPENBLOG_GHOST_STATUS:
    "Status for direct publisher use only; the workflow sets the status from the publication policy",
  OPENBLOG_WORDPRESS_ON_EXISTING:
    "When a post with the same slug exists: update it or fail with conflict",
  OPENBLOG_TAXONOMY_PROVIDER:
    "static (lists below) or wordpress (read from the site; needs the endpoint)",
  OPENBLOG_TAXONOMY_CATEGORIES: "Comma-separated category names",
  OPENBLOG_TAXONOMY_TAGS: "Comma-separated tag names",
  OPENBLOG_TAXONOMY_FILE: 'JSON { "categories": [], "tags": [] }; the two lists above win',
  OPENBLOG_TAXONOMY_ALLOW_CREATE: "Let the WordPress provider create missing categories and tags",
  OPENBLOG_TAXONOMY_DEFAULT_CATEGORY: "Category used when none is chosen",
  OPENBLOG_TAXONOMY_MAX_TAGS: "Maximum tags per article",
  OPENBLOG_TAXONOMY_CACHE_TTL_SECONDS: "How long WordPress taxonomy lookups are cached",
  OPENBLOG_CONTENT_LANGUAGE:
    "Language of the generated articles, a code such as en, it or pt-BR; a brief's language overrides it",
  OPENBLOG_FETCH_ALLOW_PRIVATE:
    "Allow loopback, private, link-local, CGNAT and metadata addresses; only for local development",
  OPENBLOG_FETCH_ALLOWED_HOSTS:
    "Comma-separated hostnames (exact match, case-insensitive, also checked on redirects); unset: any public host",
  OPENBLOG_FETCH_TIMEOUT_MS: "Deadline for one fetch, redirects and body included",
  OPENBLOG_FETCH_MAX_BYTES: "A larger response is refused (fetch_too_large)",
  OPENBLOG_FETCH_MAX_REDIRECTS: "Redirects followed; each one is validated again",
  OPENBLOG_FETCH_USER_AGENT: "User-Agent header",
  OPENBLOG_RESEARCH_SOURCES_FILE:
    "YAML or JSON file listing the feeds and sitemaps that research collect reads",
  OPENBLOG_RESEARCH_AUTO_SOURCES:
    "With subjects, find topics on Wikipedia and in feeds the agent discovers and keeps itself; no key needed",
  OPENBLOG_RESEARCH_MIN_FRESH:
    "With fewer new candidates than this, the model proposes subtopics not yet covered (at most daily; 0: never)",
  OPENBLOG_RESEARCH_ENRICH:
    "Ask the model for an angle, working title, target keyword and motivation for new candidates when they are collected (one call each)",
  OPENBLOG_RESEARCH_ENRICH_LIMIT:
    "With OPENBLOG_RESEARCH_ENRICH, how many of the best new candidates of a collection are enriched",
  OPENBLOG_RESEARCH_MAX_COST:
    "Stop enriching in one invocation (a collection, topics enrich --top) once the provider-reported cost in USD reaches this; separate from the run budgets",
  OPENBLOG_RESEARCH_AUTO_ACCEPT_MIN_SCORE:
    "Candidates scoring at least this (0-100) are accepted without a human when collected; unset: only a person accepts",
  OPENBLOG_NOTIFY_WEBHOOK_URL:
    "Webhook posted to when a run needs a person. A secret: Slack and Discord put a token in the path; never logged",
  OPENBLOG_NOTIFY_EVENTS:
    "Comma-separated events that are sent (autopilot_attention included by default); also published, duplicate and schedule_limit_reached",
  OPENBLOG_NOTIFY_FORMAT:
    'generic JSON, or a slack ({ "text" }) or discord ({ "content" }) message',
  OPENBLOG_NOTIFY_BASE_URL:
    "Public address of the server; when set the message links GET /runs/{id}",
  OPENBLOG_SCHEDULE_MAX_RUNS_PER_DAY:
    "No run is started when this many runs were created in the last 24 hours (every run counts, manual ones too)",
  OPENBLOG_SCHEDULE_MAX_COST_PER_DAY:
    "No run is started when the steps finished in the last 24 hours cost this many USD, from the stored usage",
  OPENBLOG_SCHEDULE_ALLOWED_WINDOW:
    "Local time window HH:MM-HH:MM (it may cross midnight, e.g. 22:00-06:00) in which a run may be started",
  OPENBLOG_SCHEDULE_LOCK_TTL_MINUTES:
    "After this long the lock of a run-once whose process died is taken over; keep it above the longest run",
  OPENBLOG_INTERNAL_LINKS_MAX:
    "Related live articles of the blog (its older posts included) offered to the writer as links (0 to 10); 0 turns the feature off. Unset: 3 with the autopilot, otherwise off",
  OPENBLOG_INTERNAL_LINKS_MIN_SIMILARITY:
    "With embeddings on, live articles less similar in meaning than this (0 to 1) are not offered as links",
  OPENBLOG_SOURCES_ALLOW_PARTIAL:
    "A source page that cannot be read is skipped (and logged) instead of failing the run",
  OPENBLOG_SOURCES_MAX_CHARS_PER_SOURCE: "Characters of text kept from one page",
  OPENBLOG_FACT_CHECK:
    "Check every factual claim of an article with sources against them; unsupported claims are corrected, or the article is not published",
  OPENBLOG_IMAGE_STRATEGY:
    "How each article gets a cover image: stock photos, ai generation, stock-then-ai (generate only when no photo fits) or off",
  OPENBLOG_IMAGE_LICENSES:
    "Licenses a stock photo may have: commercial-modification (CC0, public domain, CC BY, CC BY-SA, Pexels, Unsplash), commercial (also CC BY-ND) or any (also non-commercial)",
  OPENBLOG_IMAGE_MIN_RELEVANCE:
    "A stock photo less relevant to the article than this (0 to 1) is not used",
  OPENBLOG_STATS_TRACKER_URL:
    "Public address of the container's tracker path (/t/): new articles carry an anonymous, cookieless view counter",
  OPENBLOG_SEARCH_CONSOLE_SITE:
    "Google Search Console property (sc-domain:myblog.com or https://myblog.com/) read once a day",
  OPENBLOG_SEARCH_CONSOLE_CREDENTIALS:
    "JSON key of a Google service account added as a user of that Search Console property",
  OPENBLOG_PEXELS_API_KEY:
    "Pexels API key, free at https://www.pexels.com/api/ (secret); Pexels is searched before Openverse",
  OPENBLOG_UNSPLASH_ACCESS_KEY:
    "Unsplash access key, free at https://unsplash.com/developers (secret); not used for WordPress, whose featured images must be copies",
  OPENBLOG_CLOUDFLARE_ACCOUNT_ID:
    "Cloudflare account id, for AI covers with Workers AI (FLUX.1 schnell, free daily allocation)",
  OPENBLOG_CLOUDFLARE_API_TOKEN: "Cloudflare API token with the Workers AI permission (secret)",
  OPENBLOG_IMAGE_API_BASE_URL:
    "Base URL of an OpenAI-compatible images API (/images/generations), for AI covers when Cloudflare is not set",
  OPENBLOG_IMAGE_API_KEY: "Key of that images API (secret)",
  OPENBLOG_IMAGE_API_MODEL: "Image model of that API",
  OPENBLOG_IMAGE_API_COST: "USD one image of that API costs, counted in the run's cost",
  OPENBLOG_AI_NOTE: "Add a note below every article saying it was written with the help of AI",
  OPENBLOG_AI_NOTE_TEXT:
    "Your own text for the AI note, in the blog's language; empty keeps the built-in one",
  OPENBLOG_SOURCES_MAX_CHARS_TOTAL:
    "Characters shared by all pages of a run; each page gets an equal share, never above the limit",
  OPENBLOG_PROMPTS_DIR:
    "Directory with optional planner.md, writer.md, editor.md, seo.md, classification.md and review.md",
  OPENBLOG_ALLOW_DUPLICATES:
    "Generate even if the topic, slug or title was already published (same as --force on every run)",
  OPENBLOG_DUPLICATE_SEMANTIC_THRESHOLD:
    "Cosine similarity (0 to 1) from which a stored article makes a new topic or article a semantic duplicate",
  OPENBLOG_HOST:
    "Address the server listens on; 0.0.0.0 (set in the Docker image) listens on every interface",
  OPENBLOG_ALLOWED_HOSTS:
    "Comma-separated Host names answered besides localhost, 127.0.0.1 and ::1; any other gets 421 host_not_allowed",
  OPENBLOG_API_KEY:
    "Secret every run request must present; unset: the key generated in OPENBLOG_DATA_DIR",
  OPENBLOG_CORS_ORIGINS:
    "Comma-separated browser origins allowed to call the server; none means no CORS headers",
  OPENBLOG_API_CONCURRENCY: "Runs executed at the same time",
  OPENBLOG_API_QUEUE_SIZE: "Runs allowed to wait for a free slot; more requests get 429",
  OPENBLOG_RUN_STALE_AFTER_MINUTES:
    "Minutes without activity (run or step written) after which a started/running run is recovered as interrupted",
  OPENBLOG_REVIEW_ENABLED: "Turn the editorial review on",
  OPENBLOG_REVIEW_MIN_SCORE: "Minimum overall score (0 to 10) for the article to go on",
  OPENBLOG_MAX_TOKENS_PER_RUN: "Maximum total tokens (prompt + completion) of one run",
  OPENBLOG_MAX_COST_PER_RUN: "Maximum cost of one run in USD, as reported by the provider",
  OPENBLOG_QUALITY_MAX_ATTEMPTS: "Regenerations before the run is parked as needs_review",
  OPENBLOG_QUALITY_MIN_WORDS: "Minimum word count",
  OPENBLOG_QUALITY_MAX_WORDS: "Maximum word count",
  OPENBLOG_QUALITY_MIN_H2: "Minimum number of ## sections",
  OPENBLOG_QUALITY_MIN_OUTLINE_COVERAGE:
    "Share of outline sections (0 to 1) the article must cover",
  OPENBLOG_QUALITY_MIN_EDIT_RATIO:
    "The edited text must be at least this fraction of the written length",
  OPENBLOG_QUALITY_MAX_EDIT_RATIO: "...and at most this multiple of it",
  OPENBLOG_QUALITY_KEYWORD_MIN_DENSITY:
    "With a target keyword: its words must be at least this share (0 to 1) of the article",
  OPENBLOG_QUALITY_KEYWORD_MAX_DENSITY:
    "...and at most this share, above which the keyword looks stuffed"
};
