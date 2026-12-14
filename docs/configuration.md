# Configuration

Configuration comes from environment variables, validated by `loadEnv()` in `packages/config` (Zod), and from stored runtime settings (below). A `.env` file in the working directory is loaded automatically; copy [`.env.example`](../.env.example) to start. An invalid value stops the command with a message naming the variable (never its value).

## Bootstrap, runtime and stored settings

Every variable on this page is one of three kinds (ADR-048):

- **Bootstrap**, environment only, never stored, read at start: `OPENBLOG_APP_NAME`, `OPENBLOG_ENV`, `OPENBLOG_PORT`, `OPENBLOG_HOST`, `OPENBLOG_ALLOWED_HOSTS`, `OPENBLOG_DATA_DIR`, `OPENBLOG_LOG_LEVEL`, `OPENBLOG_LOG_PRETTY`, `OPENBLOG_MEMORY_DB_PATH`, `OPENBLOG_API_KEY`, `OPENBLOG_SECRETS_KEY`, `OPENBLOG_CORS_ORIGINS`, `OPENBLOG_API_CONCURRENCY`, `OPENBLOG_API_QUEUE_SIZE`, `OPENBLOG_RUN_STALE_AFTER_MINUTES`. Changing one needs a restart.
- **Credentials** (`OPENROUTER_API_KEY`, `OPENAI_COMPATIBLE_API_KEY`, `OPENAI_COMPATIBLE_HEADERS`, `OPENBLOG_WORDPRESS_APPLICATION_PASSWORD`, `OPENBLOG_GHOST_ADMIN_API_KEY`, `OPENBLOG_NOTIFY_WEBHOOK_URL`): from the environment, or stored **encrypted** with `openblog secrets set` (or `PUT /settings/secrets/{name}`), never in a settings version and never readable back (see [Credentials](#credentials)).
- **Runtime**: everything else (providers and models, publishers and default publisher, publication policy, taxonomy, quality and review thresholds, budgets, duplicates, content language, research sources, fetcher, scheduler limits, notifications, prompt overrides, internal links, grounded generation). These can also be **stored** in the database with `openblog config set` and change without a restart.

Precedence, field by field: an environment variable that is set (non-empty) **wins and locks the field** (a stored value is ignored and `config set` refuses it); otherwise the value of the active stored version; otherwise the default on this page. `openblog config show` prints every field with its source (`env`, `stored`, `default`), kind and lock, secrets as `(set)`/`(unset)`.

Stored settings are versioned (`settings_versions` table): every `config set`, `config unset` or `config import` writes a new version with its time, author and `--note`, and the latest is active. A value is validated with the same Zod schema before it is written; an invalid one is refused with the reason and nothing is stored. Each run records the version it started with (`settingsVersion` in `list --json` and `GET /runs/{id}`; `null` when nothing was stored). A new run uses the active version; `resume`, `revise`, `approve` and `reject` use the run's own version (under the current environment); runs in progress are never affected. The server picks up a new version on its next request; there is nothing to restart.

### From the dashboard

The dashboard's **Settings** page (ADR-053) shows every setting in groups (providers and models, publishing, quality and review, budgets, taxonomy, language, research sources, schedule, notifications, prompts, and the read-only server settings), each with its description, effective value, source and default. A setting locked by the environment is read-only and says so; bootstrap settings are shown read-only. Changes are collected, shown as a diff (stored now → new) with an optional note, and saved as one new version; an invalid value is refused under its field and nothing is stored. Credentials are write-only fields saved one by one. The **History** lists the versions with what each changed, and **Roll back to this** stores a new version with the settings of an older one (credentials are not versioned and stay as they are). Connection tests check the saved configuration without publishing: a provider gets one tiny prompt (model and latency are reported), WordPress authenticates and lists one draft, Ghost lists one post, Markdown writes and removes a probe file, a feed or sitemap (or the whole sources file) is fetched and parsed, and the webhook receives one test message. The same is available over HTTP: `GET /settings`, `PUT /settings`, `GET /settings/history`, `POST /settings/rollback/{version}` and `POST /settings/test/{provider/{id},publisher/{id},source,notification}` (see [Operations](operations.md#http-api)).

## Credentials

Credentials can be set and replaced while the server runs, and are write-only (ADR-049): `openblog secrets set NAME` (value piped on stdin, or as a second argument), `openblog secrets clear NAME`, `openblog secrets list` (set or not, `env` or `stored`, last update), or `GET /settings/secrets`, `PUT /settings/secrets/{name}` `{ "value": "…" }` and `DELETE /settings/secrets/{name}`. No command, endpoint, error or log line returns a stored value. An environment variable wins and locks the credential, as for other settings. Setting or clearing one writes a settings version without the value, so the next run uses it without a restart.

Values are encrypted with AES-256-GCM (a random IV per value, the credential's name as authenticated data) in the `secrets` table. The key is `OPENBLOG_SECRETS_KEY` if set, otherwise `secret.key` in `OPENBLOG_DATA_DIR`, generated on first start (mode `0600`). If credentials are stored and the key is missing or does not decrypt them, start-up fails with a message saying what to restore; if the key is lost for good, `openblog secrets reset` deletes the stored credentials so they can be set again. `openblog secrets rotate-key` re-encrypts every value with a new key (written to `secret.key`; with `OPENBLOG_SECRETS_KEY`, pass the new key in `OPENBLOG_SECRETS_NEW_KEY` and then replace the variable).

The encryption protects a leaked copy of the database. It does not protect against someone who can read the whole data volume, where `secret.key` lives next to it: back up both, and keep the backups as private as the credentials themselves.

| Variable               | Default                             | Purpose                                                      |
| ---------------------- | ----------------------------------- | ------------------------------------------------------------ |
| `OPENBLOG_SECRETS_KEY` | `secret.key` in `OPENBLOG_DATA_DIR` | Base64 32-byte key encrypting stored credentials (bootstrap) |

Files referenced by settings (`OPENBLOG_TAXONOMY_FILE`, `OPENBLOG_RESEARCH_SOURCES_FILE`, `OPENBLOG_PROMPTS_DIR`) keep working: the setting stores the path, the file holds the content. `openblog config export` prints the stored values as JSON and `openblog config import <file>` (JSON or YAML, `KEY: value`) stores a file as a new version, so a whole configuration can be moved between installations.

`npm run check:docs` fails if a variable of the schema is missing from this page or from `.env.example`.

Secrets: `OPENROUTER_API_KEY`, `OPENAI_COMPATIBLE_API_KEY`, `OPENAI_COMPATIBLE_HEADERS`, `OPENBLOG_WORDPRESS_APPLICATION_PASSWORD`, `OPENBLOG_GHOST_ADMIN_API_KEY`, `OPENBLOG_NOTIFY_WEBHOOK_URL`, `OPENBLOG_API_KEY` and `OPENBLOG_SECRETS_KEY`. They are redacted in logs; never commit `.env`.

Booleans accept only `true` or `false`. An empty value (`FOO=`) counts as unset.

## Application and logging

| Variable                  | Default                   | Purpose                                                                           |
| ------------------------- | ------------------------- | --------------------------------------------------------------------------------- |
| `OPENBLOG_APP_NAME`       | `OpenBlogAgent`           | Name reported by the server's `/version`                                          |
| `OPENBLOG_ENV`            | `development`             | `development`, `test` or `production`                                             |
| `OPENBLOG_PORT`           | `3000`                    | Port of the optional HTTP server                                                  |
| `OPENBLOG_LOG_LEVEL`      | `info`                    | `fatal`, `error`, `warn`, `info`, `debug` or `trace`                              |
| `OPENBLOG_LOG_PRETTY`     | `false`                   | Human-readable logs (pino-pretty) instead of JSON lines; logs always go to stderr |
| `OPENBLOG_MEMORY_DB_PATH` | `data/openblog-memory.db` | SQLite file holding runs, steps and articles; see [Operations](operations.md)     |
| `OPENBLOG_DATA_DIR`       | the database's directory  | Files kept beside the database: the generated API key (`api-key`, mode `0600`)    |

## LLM providers

`OPENBLOG_PROVIDERS` lists the providers in the order they are tried (default `openrouter,ollama`). A listed provider that is not configured is skipped: OpenRouter without `OPENROUTER_API_KEY`, the OpenAI-compatible one without `OPENAI_COMPATIBLE_BASE_URL` (Ollama needs nothing). The next provider is used only when the current one is unavailable (network error, timeout, 429, 5xx), never for auth, configuration or response errors, which would fail the same way elsewhere. So by default OpenRouter is used first when it has a key, and Ollama is the fallback (ADR-050).

| Variable                 | Default                  | Purpose                                                                   |
| ------------------------ | ------------------------ | ------------------------------------------------------------------------- |
| `OPENROUTER_API_KEY`     | none                     | OpenRouter API key (secret)                                               |
| `OPENROUTER_MODEL`       | `openai/gpt-4o-mini`     | OpenRouter model                                                          |
| `OPENROUTER_SITE_URL`    | none                     | Optional `HTTP-Referer` header                                            |
| `OPENROUTER_SITE_NAME`   | none                     | Optional `X-Title` header                                                 |
| `OLLAMA_BASE_URL`        | `http://127.0.0.1:11434` | Ollama server (in Docker: the host's address)                             |
| `OLLAMA_MODEL`           | `llama3.1`               | Ollama model                                                              |
| `OLLAMA_EMBEDDING_MODEL` | `nomic-embed-text`       | Ollama embeddings model (only with `OPENBLOG_EMBEDDINGS_PROVIDER=ollama`) |

| Variable                            | Default                   | Purpose                                                                                                  |
| ----------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------- |
| `OPENBLOG_PROVIDERS`                | `openrouter,ollama`       | Providers tried in order, comma-separated: `openrouter`, `openai-compatible`, `ollama`                   |
| `OPENAI_COMPATIBLE_BASE_URL`        | none                      | Base URL of an OpenAI-compatible API up to the version, e.g. `https://api.openai.com/v1`; unset: skipped |
| `OPENAI_COMPATIBLE_API_KEY`         | none                      | Bearer key (secret); local servers usually need none                                                     |
| `OPENAI_COMPATIBLE_MODEL`           | none                      | Chat model; required when the provider is used                                                           |
| `OPENAI_COMPATIBLE_EMBEDDING_MODEL` | `OPENAI_COMPATIBLE_MODEL` | Embeddings model on the same endpoint                                                                    |
| `OPENAI_COMPATIBLE_HEADERS`         | none                      | Extra headers as a JSON object of strings (secret), e.g. `{"api-key":"..."}` for Azure OpenAI            |

### OpenAI-compatible endpoints

One provider covers every service that speaks the OpenAI Chat Completions API (`POST {base}/chat/completions`), with the same timeouts, retries and error classification as OpenRouter:

| Service          | `OPENAI_COMPATIBLE_BASE_URL`                      | Notes                                                |
| ---------------- | ------------------------------------------------- | ---------------------------------------------------- |
| OpenAI           | `https://api.openai.com/v1`                       | Key in `OPENAI_COMPATIBLE_API_KEY`                   |
| Azure OpenAI     | `https://<resource>.openai.azure.com/openai/v1`   | Key as `OPENAI_COMPATIBLE_HEADERS={"api-key":"..."}` |
| Groq             | `https://api.groq.com/openai/v1`                  | Key in `OPENAI_COMPATIBLE_API_KEY`                   |
| LM Studio        | `http://127.0.0.1:1234/v1`                        | No key; in Docker use `host.docker.internal`         |
| vLLM / llama.cpp | `http://<host>:8000/v1` / `http://<host>:8080/v1` | No key unless the server sets one                    |

These services rarely report a cost, so the run budget counts tokens (`OPENBLOG_MAX_TOKENS_PER_RUN`), as with Ollama (ADR-026). The per-step models below go to the first provider of the list only.

### Model per step

Each step can use its own model, for example a cheap one for classification and a stronger one for the writer. A variable left unset means the provider's default model (`OPENROUTER_MODEL`, or `OLLAMA_MODEL`), so nothing changes without them. The writer's variable also applies to its regenerations. Usage and the run budget stay shared by all steps.

| Variable                        | Default | Purpose                                                                          |
| ------------------------------- | ------- | -------------------------------------------------------------------------------- |
| `OPENBLOG_MODEL_PLANNER`        | none    | Model of the planner (outline)                                                   |
| `OPENBLOG_MODEL_WRITER`         | none    | Model of the writer                                                              |
| `OPENBLOG_MODEL_EDITOR`         | none    | Model of the editor                                                              |
| `OPENBLOG_MODEL_SEO`            | none    | Model of the SEO agent                                                           |
| `OPENBLOG_MODEL_CLASSIFICATION` | none    | Model of the classification step                                                 |
| `OPENBLOG_MODEL_REVIEW`         | none    | Model of the optional editorial review                                           |
| `OPENBLOG_MODEL_RESEARCH`       | none    | Model that builds the editorial profile and proposes angles for topic candidates |

The values are OpenRouter model ids (`vendor/model`). When OpenRouter is not configured and Ollama is the provider, they are sent to Ollama as its model names. When a provider is only the fallback for a failed call, the per-step value is **not** sent: it uses its own model (`OLLAMA_MODEL`, `OPENAI_COMPATIBLE_MODEL`, `OPENROUTER_MODEL`), because a model id of one service means nothing to the next. With `OPENBLOG_PROVIDERS` starting with `openai-compatible`, write the per-step values as that service's model names. The model the provider reports for each step execution is stored (`workflow_steps.model`) and shown by `list --json` (`models`, the latest model of each step) and `GET /runs/{id}` (`model` per step, plus `models`).

## Publishing

| Variable                                  | Default           | Purpose                                                                                        |
| ----------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------- |
| `OPENBLOG_PUBLICATION_POLICY`             | `draft`           | `draft`, `publish_after_approval` or `publish_if_gate_passes`; see [Publishing](publishing.md) |
| `OPENBLOG_DEFAULT_PUBLISHER`              | none              | `markdown`, `wordpress` or `ghost`; `--publisher` overrides it per command                     |
| `OPENBLOG_OUTPUT_DIR`                     | `output/articles` | Where the Markdown publisher writes `{slug}.md`                                                |
| `OPENBLOG_MARKDOWN_OVERWRITE`             | `false`           | Let the Markdown publisher replace an existing file                                            |
| `OPENBLOG_WORDPRESS_ENDPOINT`             | none              | REST base URL ending in `/wp-json/wp/v2`                                                       |
| `OPENBLOG_WORDPRESS_USERNAME`             | none              | WordPress user that owns the application password                                              |
| `OPENBLOG_WORDPRESS_APPLICATION_PASSWORD` | none              | WordPress application password (secret)                                                        |
| `OPENBLOG_WORDPRESS_STATUS`               | none              | Status for direct publisher use only; the workflow sets the status from the publication policy |
| `OPENBLOG_GHOST_ENDPOINT`                 | none              | Ghost site URL, e.g. `https://blog.example.com`; setting it registers the Ghost publisher      |
| `OPENBLOG_GHOST_ADMIN_API_KEY`            | none              | Admin API key `<id>:<secret>` of a custom integration (secret)                                 |
| `OPENBLOG_GHOST_STATUS`                   | none              | Status for direct publisher use only; the workflow sets the status from the publication policy |
| `OPENBLOG_WORDPRESS_ON_EXISTING`          | `update`          | When a post with the same slug exists: `update` it or fail with `conflict`                     |

## Taxonomy (categories and tags offered to the classifier)

| Variable                              | Default         | Purpose                                                                        |
| ------------------------------------- | --------------- | ------------------------------------------------------------------------------ |
| `OPENBLOG_TAXONOMY_PROVIDER`          | `static`        | `static` (lists below) or `wordpress` (read from the site; needs the endpoint) |
| `OPENBLOG_TAXONOMY_CATEGORIES`        | none            | Comma-separated category names                                                 |
| `OPENBLOG_TAXONOMY_TAGS`              | none            | Comma-separated tag names                                                      |
| `OPENBLOG_TAXONOMY_FILE`              | none            | JSON `{ "categories": [], "tags": [] }`; the two lists above win               |
| `OPENBLOG_TAXONOMY_ALLOW_CREATE`      | `false`         | Let the WordPress provider create missing categories and tags                  |
| `OPENBLOG_TAXONOMY_DEFAULT_CATEGORY`  | `Uncategorized` | Category used when none is chosen                                              |
| `OPENBLOG_TAXONOMY_MAX_TAGS`          | `5`             | Maximum tags per article                                                       |
| `OPENBLOG_TAXONOMY_CACHE_TTL_SECONDS` | `300`           | How long WordPress taxonomy lookups are cached                                 |

## Your blog

Set by the setup wizard (ADR-057); also on the Settings page. From them the model builds the editorial profile (ADR-060): subtopics, search keywords, reader questions and angles per subject, in the blog's language. It is rebuilt when any of these settings or the language change, and refreshed every 30 days; the dashboard's Blog page shows it. Without an audience or a tone, the profile's are used for the articles the scheduler starts.

| Variable                     | Default | Purpose                                                                                 |
| ---------------------------- | ------- | --------------------------------------------------------------------------------------- |
| `OPENBLOG_SUBJECTS`          | none    | What the blog is about, one subject per line or comma; the agent finds topics from them |
| `OPENBLOG_EXCLUDED_SUBJECTS` | none    | Subjects the blog never writes about, same format                                       |
| `OPENBLOG_AUDIENCE`          | none    | Default audience of every article; a brief's `audience` overrides it                    |
| `OPENBLOG_TONE`              | none    | Default tone of every article; a brief's `tone` overrides it                            |

Audience and tone reach every agent through the brief, like a brief's own fields. The subjects are the input of the automatic topic discovery (milestone M13); until it ships they are shown on the status page and used as the default topic of the wizard's trial article.

## Content language

| Variable                    | Default | Purpose                                                                                                     |
| --------------------------- | ------- | ----------------------------------------------------------------------------------------------------------- |
| `OPENBLOG_CONTENT_LANGUAGE` | `en`    | Language of the generated articles, a code such as `en`, `it` or `pt-BR`; a brief's `language` overrides it |

The planner, writer, editor and SEO prompts name the language explicitly, the article is published with it (`language` in the Markdown front matter), and the quality gate applies its language-specific phrase rules (AI disclaimers, leftover placeholders) only to the languages it knows (`en`, `it`); length, structure, outline and edit-ratio rules apply to every language. Slugs are always lowercase ASCII (accents are dropped). WordPress and Ghost receive no language field: their posts take the site's language. Other languages work, but without the phrase rules.

## Content fetcher

Research features (feeds, sitemaps, source pages) read external URLs only through one fetcher that cannot be turned into a proxy to internal networks (ADR-038).

| Variable                       | Default                                 | Purpose                                                                                                      |
| ------------------------------ | --------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `OPENBLOG_FETCH_ALLOW_PRIVATE` | `false`                                 | Allow loopback, private, link-local, CGNAT and metadata addresses; only for local development                |
| `OPENBLOG_FETCH_ALLOWED_HOSTS` | none                                    | Comma-separated hostnames (exact match, case-insensitive, also checked on redirects); unset: any public host |
| `OPENBLOG_FETCH_TIMEOUT_MS`    | `15000`                                 | Deadline for one fetch, redirects and body included                                                          |
| `OPENBLOG_FETCH_MAX_BYTES`     | `2000000`                               | A larger response is refused (`fetch_too_large`)                                                             |
| `OPENBLOG_FETCH_MAX_REDIRECTS` | `5`                                     | Redirects followed; each one is validated again                                                              |
| `OPENBLOG_FETCH_USER_AGENT`    | `OpenBlogAgent/<version> (+repository)` | `User-Agent` header                                                                                          |

Only `http` and `https` are fetched, never with credentials in the URL. Content types: HTML, XHTML, XML, RSS, Atom, plain text and JSON (Wikipedia's API).

## Research sources

| Variable                                  | Default | Purpose                                                                                                                                                   |
| ----------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENBLOG_RESEARCH_SOURCES_FILE`          | none    | YAML or JSON file listing the feeds and sitemaps that `research collect` reads                                                                            |
| `OPENBLOG_RESEARCH_AUTO_SOURCES`          | `true`  | With subjects, find topics on Wikipedia and in feeds the agent discovers and keeps itself; no key needed                                                  |
| `OPENBLOG_RESEARCH_MIN_FRESH`             | `5`     | With fewer new candidates than this, the model proposes subtopics not yet covered (at most daily; `0`: never)                                             |
| `OPENBLOG_RESEARCH_ENRICH`                | `false` | Ask the model for an angle, working title, target keyword and motivation for new candidates when they are collected (one call each)                       |
| `OPENBLOG_RESEARCH_ENRICH_LIMIT`          | `5`     | With `OPENBLOG_RESEARCH_ENRICH`, how many of the best new candidates of a collection are enriched                                                         |
| `OPENBLOG_RESEARCH_MAX_COST`              | none    | Stop enriching in one invocation (a collection, `topics enrich --top`) once the provider-reported cost in USD reaches this; separate from the run budgets |
| `OPENBLOG_RESEARCH_AUTO_ACCEPT_MIN_SCORE` | none    | Candidates scoring at least this (0-100) are accepted without a human when collected; unset: only a person accepts                                        |

```yaml
sources:
  - name: Example Blog # unique, shown in reports and on candidates
    type: feed # RSS 2.0, RSS 1.0 or Atom
    url: https://example.com/feed.xml
    weight: 1 # 0-10, default 1; the heavier source wins when two list the same article
    exclude: [sponsored] # drop entries mentioning any of these (title, summary or URL)
  - name: Docs
    type: sitemap # XML sitemap or sitemap index
    url: https://docs.example.net/sitemap.xml
    include: [guides] # keep only entries mentioning at least one of these
```

The sources file is optional once the blog has subjects: the automatic sources (ADR-061) need nothing else, and the file adds to them.

### Automatic sources

With `OPENBLOG_SUBJECTS` set and `OPENBLOG_RESEARCH_AUTO_SOURCES=true`, every collection also reads, in the blog's language and with no key:

- **Wikipedia**: six searches per collection on the subjects and subtopics of the editorial profile (ADR-060), taken in turn; pages on topic become evergreen candidates (weight 1) grounded on the page itself. Answers are reused for a week.
- **The feeds the agent keeps**: read at every collection (weight 1.5, so a site's own article wins a merge); only entries about a subject (its words, or its meaning with embeddings) become candidates. A feed is dropped after 3 failed reads in a row, or 3 collections in a row with under 20% of entries on topic.
- **Feed discovery**: while fewer than 20 feeds are kept, up to 3 new sites per collection, taken from the external links of the Wikipedia pages found (catalogues, archives, social networks and encyclopedias left out). The agent reads the site's `robots.txt`, then its home page for `<link rel="alternate">` RSS or Atom feeds (else `/feed`), and keeps a feed that parses, has at least 3 entries and is on topic; a site turned down is not looked at again.
- **Gap analysis**: when fewer than `OPENBLOG_RESEARCH_MIN_FRESH` candidates are `new`, at most once a day, the model proposes subtopics the blog has not covered; proposals close to a published or queued article (words, or meaning with embeddings) are skipped, the others are grounded on a Wikipedia page that is not already a candidate.

Requests to one host are at least a second apart, through the content fetcher above. News search feeds (Google News, Bing News) are not used: their terms allow only personal, non-commercial readers, and Google's `robots.txt` forbids its RSS search to crawlers. The dashboard's Blog page lists the feeds kept and dropped (`GET /topics/sources`).

Unknown fields, duplicate names and non-http(s) URLs are rejected with the file name and every problem. All requests go through the content fetcher above, so its limits and address rules apply.

Collected candidates are scored from 0 to 100 and stored in the topic backlog (ADR-040): up to 40 points for recency (linear over 30 days, 10 when undated), up to 30 for the source weight (weight 2 or more is the maximum, the default 1 earns half), 10 per matched `include` keyword up to 20 and minus 20 per matched `exclude` keyword up to 40, and minus up to 60 for token overlap (Jaccard of the significant words) of 0.4 or more with an already published or parked article. A title identical to one of those is not stored at all. The breakdown and a one-line motivation are stored with the score. Enrichment (ADR-044) never changes the score or the order: it only adds a proposal to the candidate.

## Notifications

| Variable                      | Default                                                                     | Purpose                                                                                                            |
| ----------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `OPENBLOG_NOTIFY_WEBHOOK_URL` | none                                                                        | Webhook posted to when a run needs a person. **A secret**: Slack and Discord put a token in the path; never logged |
| `OPENBLOG_NOTIFY_EVENTS`      | `awaiting_approval,needs_review,failed,budget_exceeded,autopilot_attention` | Comma-separated events that are sent; also `published`, `duplicate` and `schedule_limit_reached`                   |
| `OPENBLOG_NOTIFY_FORMAT`      | `generic`                                                                   | `generic` JSON, or a `slack` (`{ "text" }`) or `discord` (`{ "content" }`) message                                 |
| `OPENBLOG_NOTIFY_BASE_URL`    | none                                                                        | Public address of the server; when set the message links `GET /runs/{id}`                                          |

Without a webhook nothing is sent. See Notifications in `docs/operations.md` and ADR-043.

## Scheduler

Used by `openblog schedule run-once` (see Scheduling in `docs/operations.md`, ADR-042). The server runs the same call by itself every `OPENBLOG_SCHEDULE_INTERVAL_MINUTES` once `OPENBLOG_SCHEDULER_ENABLED` is on (ADR-055): no cron and no second container. It reads the active settings at every tick, so turning it on from the dashboard (or the setup wizard) takes effect without a restart; until then the log says `Scheduler waiting`. The lock keeps it from overlapping a `run-once` started elsewhere.

| Variable                                  | Default      | Purpose                                                                                                             |
| ----------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------- |
| `OPENBLOG_SCHEDULE_MAX_RUNS_PER_DAY`      | none         | No run is started when this many runs were created in the last 24 hours (every run counts, manual ones too)         |
| `OPENBLOG_SCHEDULE_MAX_COST_PER_DAY`      | none         | No run is started when the steps finished in the last 24 hours cost this many USD, from the stored usage            |
| `OPENBLOG_SCHEDULE_ALLOWED_WINDOW`        | none         | Local time window `HH:MM-HH:MM` (it may cross midnight, e.g. `22:00-06:00`) in which a run may be started           |
| `OPENBLOG_SCHEDULE_LOCK_TTL_MINUTES`      | `120`        | After this long the lock of a `run-once` whose process died is taken over; keep it above the longest run            |
| `OPENBLOG_SCHEDULER_ENABLED`              | `false`      | The server runs `schedule run-once` (with collection when sources are configured) by itself every interval          |
| `OPENBLOG_AUTOPILOT`                      | `false`      | Unattended mode: picks candidates, revises, resumes and discards runs so nothing waits for a person (ADR-058)       |
| `OPENBLOG_AUTOPILOT_MAX_REVISIONS`        | `2`          | Automatic revisions of an article that fails the checks before the autopilot discards it (0-5)                      |
| `OPENBLOG_AUTOPILOT_PAUSE_AFTER_FAILURES` | `3`          | Consecutive failed runs after which the autopilot pauses itself until a probe succeeds (ADR-059)                    |
| `OPENBLOG_SELECTION_MAX_SAME_SUBJECT`     | `2`          | With the autopilot, articles in a row on one subject before another subject must come next (`0`: no limit; ADR-062) |
| `OPENBLOG_SCHEDULE_INTERVAL_MINUTES`      | `60`         | Minutes between two scheduler calls of the server (at least 5)                                                      |
| `OPENBLOG_POSTS_PER_WEEK`                 | none         | Articles the scheduler starts per rolling 7 days at most                                                            |
| `OPENBLOG_PUBLISH_DAYS`                   | none         | Days it starts an article on (`mon,tue,wed,thu,fri,sat,sun`), one per day                                           |
| `OPENBLOG_PUBLISH_TIME`                   | none         | Time of day (`HH:MM`) from which a publishing day's article is started                                              |
| `OPENBLOG_TIMEZONE`                       | the server's | IANA time zone of the days, the time and the month (`Europe/Rome`); the wizard takes the browser's                  |
| `OPENBLOG_MAX_COST_PER_MONTH`             | none         | No article is started once the steps of the calendar month cost this many USD                                       |
| `OPENBLOG_CALENDAR_BUFFER`                | `2`          | Publishing calendar: ready articles kept ahead of the slots (0 to 10; `0`: no calendar; ADR-067)                    |
| `OPENBLOG_CALENDAR_NEWS_MAX_AGE_DAYS`     | `3`          | A news article waiting in the calendar older than this many days at its slot is discarded, not published            |
| `OPENBLOG_CALENDAR_NEWS_IMMEDIATE`        | `false`      | News articles of the calendar go live as soon as they are ready (they still use up the next slot)                   |

The weekly rhythm (ADR-057): with publishing days, a call starts at most one article per day, from the publishing time, and `OPENBLOG_POSTS_PER_WEEK` caps a rolling week; the monthly cap is counted from the first day of the month in the schedule's time zone. These waits are the normal shape of a schedule: they are recorded (`not_publishing_day`, `before_publish_time`, `already_ran_today`, `max_posts_per_week`) but not notified; `max_cost_per_month` is notified like the daily limits. `GET /schedule/status` and the status page show the month's spending and the next slot.

The publishing calendar (ADR-067) is on when `OPENBLOG_AUTOPILOT` is on, `OPENBLOG_PUBLICATION_POLICY` is `publish_if_gate_passes`, `OPENBLOG_CALENDAR_BUFFER` is above 0 and a rhythm is set (`OPENBLOG_POSTS_PER_WEEK` or `OPENBLOG_PUBLISH_DAYS`). Writing and publishing then come apart. Slots are the publishing days (or, without them, `OPENBLOG_POSTS_PER_WEEK` days spread over the week, Monday first) at `OPENBLOG_PUBLISH_TIME` (default `09:00`) in `OPENBLOG_TIMEZONE`; with more articles per week than days, a day gets more slots, three hours apart. The scheduler writes an article whenever fewer than `OPENBLOG_CALENDAR_BUFFER` are ready (only the window and the cost limits stop it, not the rhythm), keeps it unpublished (`awaiting_approval`) and gives it the next free slot: a news article first, then the oldest ready one. WordPress and Ghost get it up to 24 hours ahead as a scheduled post (`future`, `scheduled`) and put it live by themselves; a Markdown file is written when the slot comes, with the slot as its `date`. A slot missed by up to 12 hours (the container was off) is filled late; an older one is skipped. A news article older than `OPENBLOG_CALENDAR_NEWS_MAX_AGE_DAYS` at its slot is discarded and its candidate retired. `GET /calendar` and the dashboard's Calendar page show the slots, the ready articles and the latest published ones.

## Internal links

| Variable                                 | Default | Purpose                                                                                                                                                                           |
| ---------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENBLOG_INTERNAL_LINKS_MAX`            | unset   | Related live articles of the blog (its older posts included) offered to the writer as links (0 to 10); 0 turns the feature off. Unset: 3 with `OPENBLOG_AUTOPILOT`, otherwise off |
| `OPENBLOG_INTERNAL_LINKS_MIN_SIMILARITY` | `0.5`   | With embeddings on, live articles less similar in meaning than this (0 to 1) are not offered as links                                                                             |

With a value above 0, a `find_links` step runs after the planner. It takes the articles that are live (run `published`, so not drafts) with a public `http(s)` address, published through the default publisher (`OPENBLOG_DEFAULT_PUBLISHER`, or any when it is unset), plus the blog's other live posts read from that publisher (WordPress or Ghost; the scheduler reads them once a day, `openblog site sync` on demand). With embeddings on (`OPENBLOG_EMBEDDINGS_PROVIDER`, `local` in the image) the candidates are ranked by meaning: the cosine similarity between the topic, keywords and outline and each article's title and description must reach `OPENBLOG_INTERNAL_LINKS_MIN_SIMILARITY`, and shared words break ties (ADR-065). Without embeddings, word overlap alone decides: the topic, keywords and outline against each article's title (3 points per shared word), tags (2), slug (1) and category (1); at least one title or tag word must be shared. The Markdown publisher stores a file path, not an address, so its articles are never offered; WordPress and Ghost give a post URL. The quality gate then rejects a link to the site that was not offered (`internal_link_not_offered`); the site is the origin of the offered links and of the default publisher's endpoint. See ADR-045.

## Grounded generation

| Variable                                | Default | Purpose                                                                                                                              |
| --------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `OPENBLOG_SOURCES_ALLOW_PARTIAL`        | `false` | A source page that cannot be read is skipped (and logged) instead of failing the run                                                 |
| `OPENBLOG_SOURCES_MAX_CHARS_PER_SOURCE` | `6000`  | Characters of text kept from one page                                                                                                |
| `OPENBLOG_SOURCES_MAX_CHARS_TOTAL`      | `15000` | Characters shared by all pages of a run; each page gets an equal share, never above the limit                                        |
| `OPENBLOG_FACT_CHECK`                   | `true`  | Check every factual claim of an article with sources against them; unsupported claims are corrected, or the article is not published |
| `OPENBLOG_AI_NOTE`                      | `true`  | Add a note below every article saying it was written with the help of AI                                                             |
| `OPENBLOG_AI_NOTE_TEXT`                 | none    | Your own text for the AI note, in the blog's language; empty keeps the built-in one                                                  |

A brief can name up to 5 `sources` (http or https URLs; `--source <url>`, repeatable, or `sources` in a brief file or the `POST /runs` body). The pages are read through the content fetcher (its address rules and limits apply), their main text is extracted and given to the planner and the writer as untrusted reference material, and the writer cites them inline by number (`[1]`, `[1][2]`). Below the article a numbered **Sources** section (`Fonti`, `Fuentes`... in the article's language) lists them, and each citation becomes a link to its source. See ADR-041 and ADR-064.

With `OPENBLOG_FACT_CHECK` (on by default) a `fact_check` step runs after the editor: the model lists the article's factual claims (numbers, dates, names, quotes, cause and effect), judges each against the sources and copies the words that back it; a "supported" verdict whose excerpt is not really in the cited source counts as unsupported. Unsupported or contradicted claims are rewritten cautiously or removed in one more call and the article is checked again; any claim still unsupported fails the quality gate (`claim_unsupported`), so the article is regenerated or parked, never published. The article then shows a **How this article was verified** box (date, claims checked, sources consulted, claims corrected or removed). The fact-check uses the review model (`OPENBLOG_MODEL_REVIEW`) and its cost is tracked like any other step. With `OPENBLOG_AI_NOTE` (on by default) every article, grounded or not, ends with a short note saying it was written with the help of AI (and checked against its sources when it was); `OPENBLOG_AI_NOTE_TEXT` replaces the built-in text, which exists in English, Italian, Spanish, French, German and Portuguese (English otherwise). The box, the sources and the note are plain Markdown, so the Markdown, WordPress and Ghost targets render them alike.

## Cover images

| Variable                         | Default                   | Purpose                                                                                                                                                                   |
| -------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENBLOG_IMAGE_STRATEGY`        | `stock-then-ai`           | `stock` photos, `ai` generation, `stock-then-ai` (generate only when no photo fits) or `off`                                                                              |
| `OPENBLOG_IMAGE_LICENSES`        | `commercial-modification` | Licenses a photo may have: `commercial-modification` (CC0, public domain, CC BY, CC BY-SA, Pexels, Unsplash), `commercial` (also CC BY-ND) or `any` (also non-commercial) |
| `OPENBLOG_IMAGE_MIN_RELEVANCE`   | `0.3`                     | A photo less relevant to the article than this (0 to 1) is not used                                                                                                       |
| `OPENBLOG_PEXELS_API_KEY`        | none                      | Pexels API key, free at <https://www.pexels.com/api/> (credential); Pexels is searched first                                                                              |
| `OPENBLOG_UNSPLASH_ACCESS_KEY`   | none                      | Unsplash access key, free at <https://unsplash.com/developers> (credential); not used for WordPress                                                                       |
| `OPENBLOG_CLOUDFLARE_ACCOUNT_ID` | none                      | Cloudflare account id, for AI covers with Workers AI (FLUX.1 schnell)                                                                                                     |
| `OPENBLOG_CLOUDFLARE_API_TOKEN`  | none                      | Cloudflare API token with the Workers AI permission (credential)                                                                                                          |
| `OPENBLOG_IMAGE_API_BASE_URL`    | none                      | An OpenAI-compatible images API (`/images/generations`), used when Cloudflare is not set                                                                                  |
| `OPENBLOG_IMAGE_API_KEY`         | none                      | Key of that images API (credential)                                                                                                                                       |
| `OPENBLOG_IMAGE_API_MODEL`       | none                      | Image model of that API                                                                                                                                                   |
| `OPENBLOG_IMAGE_API_COST`        | `0`                       | USD one image of that API costs, added to the run's cost                                                                                                                  |

Every article that passes the checks gets a cover in a `cover_image` step after classification, with nothing to configure: the model (the SEO model, `OPENBLOG_MODEL_SEO`) describes a fitting photo (English search words, an image prompt and alt text), then Pexels and Unsplash (when their keys are set) and [Openverse](https://openverse.org) (no key) are searched in that order. A photo is used only when its license is allowed, it is landscape and at least 800 pixels wide, and its title, description and tags are relevant enough: by meaning with embeddings on, by the share of search words otherwise. Photos are downloaded through the SSRF-safe fetcher (JPEG, PNG or WebP, at most 10 MB) and kept in `images/` in the data directory. With `stock-then-ai` and an image model set (Cloudflare first, then the OpenAI-compatible API), an image is generated when no photo fits; with `ai` it always is. The model writes the alt text in the blog's language. A line naming the image, its author, license and site (or saying it was generated) is added after the article, and the image becomes the post's featured image: uploaded to the WordPress media library or the Ghost images API (with alt text and credit as caption), or copied next to the Markdown file (`image`, `image_alt`, `image_credit` in the front matter). Unsplash's terms ask to show its photos from Unsplash's address: Ghost and Markdown do that, WordPress cannot, so Unsplash is skipped there. Nothing about images ever stops an article: when nothing fits or a service fails, it goes out without a cover. The image's cost (generation) is counted in the run's cost; Cloudflare's is estimated at the list price, about $0.0006, without deducting the free daily allocation. See ADR-066.

## Statistics

| Variable                              | Default | Purpose                                                                                                                                         |
| ------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENBLOG_STATS_TRACKER_URL`          | none    | Public address at which the container's `/t/` path is reachable (e.g. `https://stats.myblog.com`); new articles carry an anonymous view counter |
| `OPENBLOG_SEARCH_CONSOLE_SITE`        | none    | Search Console property: `sc-domain:myblog.com` (domain property) or `https://myblog.com/` (URL prefix)                                         |
| `OPENBLOG_SEARCH_CONSOLE_CREDENTIALS` | none    | JSON key of a Google service account added as a user of that property (a credential, stored encrypted)                                          |

Both parts are optional (ADR-068); with neither, nothing changes. With `OPENBLOG_STATS_TRACKER_URL` every article finished from then on ends with an invisible 1×1 image at `<url>/t/<run id>.gif`. The container answers it with a GIF and counts one view per article, day and referrer category (`blog`, `elsewhere`, `unknown`); it sets no cookie and stores no address, browser or time: a salted hash of address and browser lives in memory only, to count a reader once per 30 minutes and ignore more than 60 requests a minute, and the salt changes daily. Bots, link previews and prefetches are not counted, nor ids of runs that are not published. Expose only `/t/` to the internet (a reverse proxy or a Cloudflare Tunnel limited to that path): on the host of `OPENBLOG_STATS_TRACKER_URL` the server answers nothing else anyway (`404`), unless that host is also allowed for the dashboard. With Search Console, the scheduler reads clicks, impressions and position per day, page and query once a day (the last ten days up to two days ago, as Google completes them). The tracker's views (else Search Console's clicks) per day live over the last 28 days give each subject and article type a weight between 0.5 and 2, once at least 5 articles have been live for 3 days; the autopilot's selection adds 4 points per unit above 1 (ADR-062) and orders the suggested types by it. Queries with at least 20 impressions, two words or more and no article on them become candidates (source `Search Console`, at most 3 a day), grounded on a Wikipedia page like gap analysis. `GET /stats` and the dashboard's Performance page show it all.

## Prompt overrides

| Variable               | Default | Purpose                                                                                                       |
| ---------------------- | ------- | ------------------------------------------------------------------------------------------------------------- |
| `OPENBLOG_PROMPTS_DIR` | none    | Directory with optional `planner.md`, `writer.md`, `editor.md`, `seo.md`, `classification.md` and `review.md` |

A file named `<agent>.<type>.md` (for example `writer.tutorial.md` or `planner.news.md`) applies only to runs of that article type and wins over `<agent>.md` for them (ADR-063); the types are `news`, `tutorial`, `guide`, `comparison`, `list` and `analysis`.

A file replaces the instructions (role, style, tone) of that agent's prompt; a missing file keeps the built-in text, and without the variable nothing changes. The parts the code depends on are always added after your text and cannot be overridden: the output language, the brief fields, the JSON structure and rules the replies are parsed with, the outline and article text, and for the writer the requirements the quality gate enforces (no H1, H2 sections, the word range). The two ends of the pipeline therefore stay safe, while house style is yours. The reference material of a grounded run and the reference requirements are part of that fixed code too.

Placeholders, written `{{name}}` (unset brief fields render as nothing):

| Agent            | Placeholders                                                                                                                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `planner`        | `{{topic}}` (required), `{{brief.language}}`, `{{brief.audience}}`, `{{brief.tone}}`, `{{brief.targetKeyword}}`, `{{brief.secondaryKeywords}}`, `{{brief.notes}}`, `{{brief.articleType}}`, `{{brief.minWords}}`, `{{brief.maxWords}}` |
| `writer`         | `{{topic}}` (required), `{{outline}}` and the `brief.*` ones                                                                                                                                                                           |
| `editor`         | the `brief.*` ones                                                                                                                                                                                                                     |
| `seo`            | `{{outline}}` and the `brief.*` ones                                                                                                                                                                                                   |
| `classification` | `{{maxTags}}`                                                                                                                                                                                                                          |
| `review`         | `{{title}}`, `{{metaDescription}}`, `{{outline}}`                                                                                                                                                                                      |

The files are checked when the application is created (every CLI command and the server start): a missing directory, an unreadable or empty file, an unknown placeholder, a stray `{{` or a planner/writer file without `{{topic}}` stops it with a message naming the file, before any run. Each step execution stores the SHA-256 of the first prompt it sent (`workflow_steps.prompt_hash`, `promptHash` per step in `GET /runs/{id}`), so a run shows which text it used.

## Duplicates

| Variable                                | Default                                   | Purpose                                                                                                                                |
| --------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENBLOG_ALLOW_DUPLICATES`             | `false`                                   | Generate even if the topic, slug or title was already published (same as `--force` on every run)                                       |
| `OPENBLOG_EMBEDDINGS_PROVIDER`          | `local`                                   | Embeddings provider for semantic duplicates: `local` (shipped in the image, no key, ADR-055), `ollama`, `openai-compatible`, or `none` |
| `OPENBLOG_EMBEDDINGS_MODEL_DIR`         | image: `/app/models/…`; source: `models/` | Directory of the local model (bootstrap); from source, `npm run models:fetch` downloads it                                             |
| `OPENBLOG_DUPLICATE_SEMANTIC_THRESHOLD` | `0.9`                                     | Cosine similarity (0 to 1) from which a stored article makes a new topic or article a semantic duplicate                               |

Exact duplicates are always checked: the normalized topic of a published run, then the slug and title of stored articles and the publisher's own posts. Semantic detection uses the **local** embeddings model by default (ADR-055): a multilingual sentence model (`paraphrase-multilingual-MiniLM-L12-v2`, Apache-2.0, quantized ONNX) shipped in the Docker image and run on the CPU in the process, so it needs no key, no service and no network, and compares texts across languages. It loads on the first comparison (about a second and ~350 MB of memory) and is released after five idle minutes. From a source checkout run `npm run models:fetch` once; without the model files the local provider is skipped with a warning and only exact checks run. `ollama` and `openai-compatible` use a remote model instead; `none` turns semantic checks off (no extra work at all). With a provider, the title and meta description of every stored article (published, awaiting approval or parked) are embedded and kept in SQLite (`embeddings`, vector as a BLOB with the model id and dimension), and similarity is computed in code (cosine), without a vector database:

- **Topic**: before any generation, the new topic is compared with the stored articles. At or above the threshold the run stops as `duplicate` with `duplicate_semantic`, the article it matched and the score, before any text-generation call. If the embeddings provider is unavailable at this point, the run goes on (with a warning) and the check after SEO decides.
- **Article**: the `duplicate_check` step compares the new title and meta description too; a provider failure there fails the step, like any other duplicate lookup (resume retries it).
- **Topic backlog**: collected candidates get the same comparison; one at or above the threshold loses points (`overlap`) with the matched title in its motivation, like a title that shares many words. Candidate vectors are kept by URL and only new or changed candidates are embedded.

`--force` (or `OPENBLOG_ALLOW_DUPLICATES=true`) still overrides. Vectors carry the provider and model id (`ollama:nomic-embed-text`): after changing the model, vectors of the old one are ignored, never compared, until `openblog embeddings backfill` embeds the stored articles again with the new model (articles that already have a vector for it are skipped). Choose the threshold for your model: paraphrases usually score 0.85 to 0.95 with general-purpose embedding models, unrelated texts much lower.

## HTTP API

`apps/server` serves the run endpoints described in [Operations](operations.md#http-api). It is local-first (ADR-047): it listens on loopback, answers only loopback `Host` names unless told otherwise, and every endpoint that changes state needs the API key in a header. Without `OPENBLOG_API_KEY` the server generates a key on its first start and keeps it in `OPENBLOG_DATA_DIR`.

| Variable                 | Default     | Purpose                                                                                                                 |
| ------------------------ | ----------- | ----------------------------------------------------------------------------------------------------------------------- |
| `OPENBLOG_HOST`          | `127.0.0.1` | Address the server listens on; `0.0.0.0` (set in the Docker image) listens on every interface                           |
| `OPENBLOG_ALLOWED_HOSTS` | none        | Comma-separated `Host` names answered besides `localhost`, `127.0.0.1` and `::1`; any other gets `421 host_not_allowed` |

| Variable                   | Default | Purpose                                                                                |
| -------------------------- | ------- | -------------------------------------------------------------------------------------- |
| `OPENBLOG_API_KEY`         | none    | Secret every run request must present; unset: the key generated in `OPENBLOG_DATA_DIR` |
| `OPENBLOG_CORS_ORIGINS`    | none    | Comma-separated browser origins allowed to call the server; none means no CORS headers |
| `OPENBLOG_API_CONCURRENCY` | `1`     | Runs executed at the same time                                                         |
| `OPENBLOG_API_QUEUE_SIZE`  | `10`    | Runs allowed to wait for a free slot; more requests get 429                            |

| Variable                           | Default | Purpose                                                                                                            |
| ---------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------ |
| `OPENBLOG_RUN_STALE_AFTER_MINUTES` | `60`    | Minutes without activity (run or step written) after which a `started`/`running` run is recovered as `interrupted` |

## Editorial review

Off by default. When enabled, an article that passed the quality gate gets one more model call that scores SEO, readability, structure, completeness and repetition from 0 to 10. The overall score is the mean of the five (computed by the code, not the model). Below the minimum the run ends as `needs_review` with the violation `editorial_review_below_threshold`; nothing is published. Scores and rationale are stored with the `editorial_review` step, returned in `generate --json` (`review`) and shown by `list`. The extra call counts toward the run budget.

| Variable                    | Default | Purpose                                                  |
| --------------------------- | ------- | -------------------------------------------------------- |
| `OPENBLOG_REVIEW_ENABLED`   | `false` | Turn the editorial review on                             |
| `OPENBLOG_REVIEW_MIN_SCORE` | `7`     | Minimum overall score (0 to 10) for the article to go on |

## Run budget

Token usage (and the cost the provider reports, which OpenRouter does and Ollama does not) is stored for every step execution and summed per run; `list` shows the totals. A run that goes over a limit stops with the error code `budget_exceeded`, is stored as `failed` and exits with code 1. The limits cover the whole run including regenerations and, on `resume`, what earlier attempts already used.

| Variable                      | Default | Purpose                                                     |
| ----------------------------- | ------- | ----------------------------------------------------------- |
| `OPENBLOG_MAX_TOKENS_PER_RUN` | none    | Maximum total tokens (prompt + completion) of one run       |
| `OPENBLOG_MAX_COST_PER_RUN`   | none    | Maximum cost of one run in USD, as reported by the provider |

## Quality gate

The gate checks the finished article and regenerates it up to `OPENBLOG_QUALITY_MAX_ATTEMPTS` times; if it still fails the run ends as `needs_review` and nothing is published.

| Variable                                | Default | Purpose                                                                              |
| --------------------------------------- | ------- | ------------------------------------------------------------------------------------ |
| `OPENBLOG_QUALITY_MAX_ATTEMPTS`         | `2`     | Regenerations before the run is parked as `needs_review`                             |
| `OPENBLOG_QUALITY_MIN_WORDS`            | `1000`  | Minimum word count                                                                   |
| `OPENBLOG_QUALITY_MAX_WORDS`            | `2200`  | Maximum word count                                                                   |
| `OPENBLOG_QUALITY_MIN_H2`               | `3`     | Minimum number of `##` sections                                                      |
| `OPENBLOG_QUALITY_MIN_OUTLINE_COVERAGE` | `0.6`   | Share of outline sections (0 to 1) the article must cover                            |
| `OPENBLOG_QUALITY_MIN_EDIT_RATIO`       | `0.7`   | The edited text must be at least this fraction of the written length                 |
| `OPENBLOG_QUALITY_MAX_EDIT_RATIO`       | `1.3`   | ...and at most this multiple of it                                                   |
| `OPENBLOG_QUALITY_KEYWORD_MIN_DENSITY`  | `0.005` | With a target keyword: its words must be at least this share (0 to 1) of the article |
| `OPENBLOG_QUALITY_KEYWORD_MAX_DENSITY`  | `0.03`  | ...and at most this share, above which the keyword looks stuffed                     |

When the brief has a `targetKeyword` (`--keyword`), the gate also checks that the keyword appears in the SEO title, the meta description, at least one H2 heading and the introduction (the text before the first H2), and that its density stays in that range. Matching is by whole words and ignores case and diacritics. Without a keyword none of these rules run.
