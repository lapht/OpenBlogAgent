# Concepts

How OpenBlogAgent turns a topic into a published article, and the rules that keep it safe. Each section links to the reference with every option.

## The pipeline

![Article workflow](img/workflow.svg)

A **run** takes a topic and an optional [brief](getting-started.md#a-brief) through a LangGraph workflow (`article-generation-workflow`):

1. **Duplicate topic check**: a topic already published stops the run before any provider call (and, with embeddings on, a topic close in meaning to a stored article; see [Duplicates](#duplicates)).
2. **Sources and links** (optional): `read_sources` fetches the brief's source pages through the safe fetcher; `find_links` picks related live articles of the same site for internal links.
3. **Planner** (outline), **writer** (Markdown), **editor** (tightened text), **SEO** (title, meta description, slug, headings).
4. **`duplicate_check`**: slug and title against stored articles and the publishing target, and meaning when embeddings are on.
5. **Quality gate**: deterministic rules. A failing article goes back to the writer with the violations, a bounded number of times.
6. **Editorial review** (optional): an LLM second opinion with a minimum score.
7. **Classification** (category and tags from your taxonomy), then the **publisher**.

Every step's output is stored with the run. That is what lets `resume` continue a failed run from its last good step without repeating (or paying for) finished ones, and `approve` publish a stored article later. Each step records its provider, model, tokens, cost and the hash of the prompt it sent. Details: [Architecture](architecture.md), [Memory](memory.md).

## Run outcomes

A run ends as one of:

| Outcome             | Meaning                                                                  | Exit code |
| ------------------- | ------------------------------------------------------------------------ | --------- |
| `awaiting_approval` | Passed the gate; a draft is at the target (or nothing yet, by policy)    | `0`       |
| `published`         | Live (only under `publish_if_gate_passes`, or after `approve`)           | `0`       |
| `needs_review`      | The gate still failed after the allowed regenerations; nothing published | `2`       |
| `duplicate`         | Stopped by the duplicate policy                                          | `3`       |
| `failed`            | A step or the publisher failed; `resume` continues it                    | `1`       |

A reviewer then **approves**, **revises** (back to the writer with feedback) or **rejects** (terminal). Abandoned runs become `interrupted` and can be resumed. Full table: [Operations](operations.md#run-statuses).

## Publication policy

`OPENBLOG_PUBLICATION_POLICY` decides when an article goes live:

- **`draft`** (default): after the gate passes, the article is sent to the target as a draft and waits for `approve`.
- **`publish_after_approval`**: nothing is sent until `approve`.
- **`publish_if_gate_passes`**: live as soon as the gate passes. Use with care.

`approve` records who approved and when, publishes once, and refuses an article that did not pass the gate unless an override reason is given (it is recorded). See [Publishing](publishing.md).

## Quality gate

The gate is a pure rule module with configurable thresholds: word range (the brief's or `OPENBLOG_QUALITY_MIN_WORDS`–`MAX_WORDS`), minimum H2 headings, outline coverage, how much the editor changed, repeated paragraphs, the target keyword in the title, meta description, an H2 and the introduction with a density range, a references section and no links outside the brief's sources (grounded runs), and no internal links that were not offered. Violations are fed back to the writer; after `OPENBLOG_QUALITY_MAX_ATTEMPTS` the run is parked as `needs_review`. The optional editorial review (`OPENBLOG_REVIEW_ENABLED`) adds an LLM score. Thresholds: [Configuration](configuration.md#quality-gate).

## Duplicates

On by default, overridden per run with `--force` (or always with `OPENBLOG_ALLOW_DUPLICATES=true`), and the override is recorded:

- **Exact**: a normalized topic already published stops the run before any provider call; a slug or title of a stored article (published, awaiting approval or parked) or a post that already exists at the target stops it after SEO.
- **Semantic** (opt-in, `OPENBLOG_EMBEDDINGS_PROVIDER`): embeddings of stored articles are kept in SQLite; a topic or article whose cosine similarity reaches `OPENBLOG_DUPLICATE_SEMANTIC_THRESHOLD` is a duplicate, with the matched run and the score. Vectors of another embedding model are never compared. See [Configuration](configuration.md#duplicates).

## Providers and budgets

Providers are tried in the order of `OPENBLOG_PROVIDERS` (`openrouter`, `openai-compatible`, `ollama`); an unconfigured one is skipped, and the next one is used only when the current one is unavailable (network error, timeout, 429, 5xx), never for an auth or response error. Requests have a timeout and retries with backoff. Each step can use its own model (`OPENBLOG_MODEL_WRITER`…).

A run can be capped with `OPENBLOG_MAX_TOKENS_PER_RUN` and `OPENBLOG_MAX_COST_PER_RUN` (USD, when the provider reports cost): beyond the limit the run stops as `failed` with `budget_exceeded` and can be resumed with a higher limit. See [Configuration](configuration.md#llm-providers).

## Research backlog and scheduler

`research collect` reads the RSS/Atom feeds and sitemaps of `OPENBLOG_RESEARCH_SOURCES_FILE` through the safe fetcher and stores **topic candidates**, each with a 0–100 score (recency, source weight, keywords, overlap with what you already published, by words and, with embeddings, by meaning) and the motivation. A person accepts or drops them (CLI, API or the dashboard's **Topics**); the model can propose an angle on request (`topics enrich`).

`schedule run-once` is the unit of automation, meant for cron or the Compose `scheduler` service: it takes a lock, optionally collects, checks the daily run and cost limits and the time window, and generates the best accepted candidate. The publication policy still applies, so scheduled runs end as drafts by default. Notifications (webhook: generic, Slack, Discord) tell you when a run needs a person. See [Operations](operations.md#scheduling).

![The topic backlog](img/dashboard-topics.png)

## Internal links and grounded generation

- **Internal links** (`OPENBLOG_INTERNAL_LINKS_MAX` > 0, 3 by default with the autopilot): the writer is offered related live articles of the same site with their real addresses, the blog's older posts included and ranked by meaning with embeddings, and the gate rejects links to other pages of the site. See [Operations](operations.md#internal-links).
- **Grounded generation**: a brief's `sources` are read through the safe fetcher (SSRF-safe: private addresses are refused), given to the planner and writer as untrusted reference material, and the article must cite them in a references section. See [Operations](operations.md#grounded-generation).

## Settings and credentials

Configuration is split into bootstrap settings (environment only), runtime settings (environment, or stored in versions and editable from the dashboard without a restart) and credentials (environment, or stored encrypted and write-only). A run keeps the settings version it started with. See [Configuration](configuration.md) and [Security](security.md).

![Settings precedence](img/settings-precedence.svg)
