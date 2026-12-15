# Operations

How to run, inspect, recover and back up OpenBlogAgent. Settings are in [Configuration](configuration.md); what a publish does is in [Publishing](publishing.md).

## Commands

Run after `npm run build` as `npm start -- <command>` (or `openblog <command>` from the `bin` of `apps/cli`, or inside Docker).

| Command               | What it does                                                                                               |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `generate <topic>`    | Plan, write, edit, add SEO metadata, check quality, classify and publish as the policy allows              |
| `resume <id>`         | Continue a `failed` or `interrupted` run from its last good step; finished steps are not repeated          |
| `approve <id>`        | Publish a stored article live; `--override "reason"` if it failed the quality gate                         |
| `reject <id>`         | Close a stored article as rejected, for good; `--reason "why"` is required                                 |
| `revise <id>`         | Send a stored article back to the writer; `--feedback "what to change"` is required                        |
| `list`                | The 20 most recent runs, newest first, with status, failed step, total tokens and cost                     |
| `api-key rotate`      | Replace the server's generated API key and print the new one                                               |
| `password reset`      | Forget the dashboard password and sign out every browser; the server prints a new setup code               |
| `config show`         | Effective settings with source (`env`, `stored`, `default`); secrets masked                                |
| `config set <K> <V>`  | Store a runtime setting as a new settings version (`--note "why"`); the next run uses it                   |
| `config unset <K>`    | Remove a stored runtime setting (new version)                                                              |
| `config history`      | Stored settings versions, newest first, with author and note                                               |
| `secrets list`        | Credentials: set or not, from `env` or the encrypted store; values are never shown                         |
| `secrets set <K>`     | Store a credential encrypted (value piped on stdin, or as a second argument)                               |
| `secrets clear <K>`   | Remove a stored credential                                                                                 |
| `secrets rotate-key`  | Re-encrypt every stored credential with a new secrets key                                                  |
| `config export`       | The stored settings as JSON; `config import <file>` stores a JSON/YAML file as a new version               |
| `embeddings backfill` | Embed the stored articles that have no vector for the current embeddings model (semantic duplicates)       |
| `site sync`           | Read the blog's live posts from the default publisher (WordPress, Ghost), so new articles can link to them |
| `site status`         | How many of the blog's live posts are known, and when they were last read                                  |

Options: `--dry-run`, `--publisher <id>`, `--force`, `--recover-stale` (`list` only: mark runs with no activity for `OPENBLOG_RUN_STALE_AFTER_MINUTES` as `interrupted` first, logging how many), `--json`, `--help`, and for `generate` the brief options `--brief <file>` (YAML or JSON), `--language`, `--audience`, `--tone`, `--keyword`, `--min-words`, `--max-words`, `--notes`, `--source <url>` (repeatable) (flags override the file; see the README). An invalid brief exits `64` before any provider call; `--dry-run` and `--json` show the effective brief. `--dry-run` runs everything except the publish call, on a throwaway copy of the database: nothing is stored, written or sent, and earlier runs are still visible to duplicate checks, `resume` and `approve`.

## Run statuses

| Status              | Meaning                                                                                                                      | Next step                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `running`           | In progress (or the process died: it stays `running` until recovered)                                                        | Wait, or `list --recover-stale` then `resume` if the process is gone       |
| `interrupted`       | Recovered as abandoned: no activity for `OPENBLOG_RUN_STALE_AFTER_MINUTES`; its steps are kept                               | `resume <id>`                                                              |
| `awaiting_approval` | The article passed the quality gate; under `draft` a draft is at the target, under `publish_after_approval` nothing was sent | `approve <id>`                                                             |
| `published`         | The target confirmed a live post (or file)                                                                                   | none                                                                       |
| `needs_review`      | The quality gate rejected the article after the allowed regenerations; nothing was published                                 | Read the violations, then `approve <id> --override "reason"` or regenerate |
| `failed`            | A step or the publisher failed; `failed_step` and `error_code` say which                                                     | Fix the cause, then `resume <id>`                                          |
| `duplicate`         | The topic, slug or title was already published                                                                               | `generate ... --force` if intended                                         |
| `rejected`          | A reviewer closed the article with `reject`; terminal                                                                        | none (`approve`, `revise` and `resume` refuse it); `generate` again        |
| `discarded`         | The autopilot gave up: still failing the checks after its revisions, or still failing after three resumes; terminal          | none (`approve` and `resume` refuse it); the reason is in the decisions    |

A stored article also has a review state (`needs_review` → `approved` → `published`). If publishing fails during `approve`, the article stays `approved` and approving again retries it.

### Reject and revise

Both apply to runs in `needs_review` or `awaiting_approval`. Any other status is refused with a stable code: `already_published`, `already_rejected`, `invalid_state` (for example `failed`: use `resume`), `not_found`, `invalid_input` (empty reason or feedback); the CLI exits `1` and prints it as `error.code`.

- `reject <id> --reason "..."` sets the status `rejected` and stores the reason, who rejected and when. A rejected article does not count as a duplicate of later runs (topic, slug and title are free again). A draft that was already sent to a target is **not** deleted there; remove it by hand.
- `revise <id> --feedback "..."` runs the writer again with your feedback and the version you read, keeping the outline, then editor, SEO, quality gate, review, classification and publisher under the same `OPENBLOG_PUBLICATION_POLICY`. The stored brief is reused and everything counts against the run budget (what the first version spent included). Feedback, who and when are stored. If the quality gate asks for a regeneration, your feedback is kept in the writer prompt. If a draft of this run is already at the target, the revision updates that same post (same slug; the Markdown publisher replaces its own draft file). Each revision adds a writer attempt, so the run's step history shows them all. The result is one of the usual outcomes, so `needs_review` → `revise` → `awaiting_approval` → `approve` → `published` works.

## Exit codes

| Code | Meaning                                                                   |
| ---- | ------------------------------------------------------------------------- |
| `0`  | Success: published, stored and waiting for approval, or `list` / `--help` |
| `1`  | Failed: a step, the publisher or the command itself failed                |
| `2`  | Needs review: the quality gate rejected the article                       |
| `3`  | Duplicate: topic, slug or title already published                         |
| `64` | Usage error: bad command line (the usage is printed on stderr)            |

## Scripting with `--json`

With `--json`, stdout holds exactly one JSON object and nothing else (logs go to stderr). For `generate`, `resume` and `approve`:

```json
{
  "command": "generate",
  "status": "awaiting_approval",
  "exitCode": 0,
  "dryRun": false,
  "workflowId": "…",
  "topic": "…",
  "title": "…",
  "slug": "…",
  "publisherId": "markdown",
  "outputPath": "output/articles/….md",
  "remoteUrl": null,
  "failure": null,
  "violations": []
}
```

`list` returns `{ "command": "list", "status": "ok", "exitCode": 0, "runs": [...] }`. An error that stops the command returns `{ "status": "error", "exitCode": 1, "error": { "code", "message" } }`. Fields are only ever added.

## Dashboard

The server also serves a web dashboard at `/` (ADR-051): open `http://127.0.0.1:3000/` (with Compose, `--profile server up -d server`). It uses only the HTTP API below, signed in with a password (ADR-056).

- **First start.** The page asks for the setup code the server printed in its log (`docker logs <container>`) and a new password (at least 10 characters). The host name used is remembered as allowed. Afterwards it asks for the password; **Sign out** ends the session. A forgotten password: `openblog password reset`, then the new code from the log.
- **Setup wizard** (`#/setup`, ADR-057). Until it is finished (or skipped), the home page opens it: the blog's language and subjects, the AI service with a model preset and its estimated cost, where to publish, the weekly rhythm and the monthly budget, a trial article, and the start of the autopilot. Each step saves through the settings API and offers a connection test where something external is involved.
- **Home.** Whether the autopilot is on (with Pause/Resume), the next article slot, this month's spending against the budget, what it is waiting for, problems that need you in plain words, and the latest articles.
- **Calendar** (`#/calendar`, ADR-067). Read-only: the slots of the next two weeks with the article that took each (scheduled, published, or free), the ready articles against the buffer, and the latest ones that went live. Off, it says why.
- **Performance** (`#/stats`, ADR-068). The counter and Search Console state, each article's views, search clicks and impressions, what the agent learned (subject and type weights) and the searches the blog shows up for without an article.
- **Runs.** The list shows status, topic, review score, tokens, cost and age, and refreshes while a run is queued or executing. **New run** takes the topic and the optional brief (language, audience, tone, keywords, word range, notes, up to 5 source pages) and the duplicate override.
- **Run.** Steps with status, attempt, model, tokens, cost, time and error; the settings version, the brief and the decisions; the article rendered from Markdown with title, slug, category, tags, SEO metadata, quality gate violations and the editorial review. The page follows a queued run until it settles and shows the queue.
- **Topics.** The backlog with filters by status, source and minimum score, best score first: score with its breakdown, motivation, summary, link to the source page, the model's proposal, the stored brief and the decision. **Collect now** reads the sources and reports failed ones; per candidate **Accept** (with the brief to store, prefilled with the stored one, optionally using the proposal), **Generate now** (the stored brief, editable for this run; opens the run), **Propose angle** (enrich) and **Drop** (with a reason). A **Scheduler** card shows the last `schedule run-once` call, runs and cost of the last 24 hours against the limits, the window and the accepted candidates waiting. Source definitions are edited in the configuration, not here.
- **Settings.** Every setting by group with its source and lock, a diff before saving a new version, write-only credentials, the version history with rollback, and connection tests for providers, publishers, research sources and the webhook: see [Configuration](configuration.md#from-the-dashboard). A fresh install can be configured here end to end (provider, key, model, publisher and its credentials, policy) without editing `.env`.
- **Actions**, as the CLI: approve (with an override reason when the article did not pass the gate), revise with feedback, reject with a reason, resume (optionally ignoring the duplicate check). Only the actions the run's state allows are offered; the server checks them again.

`--dry-run` and `--publisher` remain CLI options. The theme follows the system; **Theme** switches it for this browser. Turning the dashboard off is not needed for security (the page holds no data), but `buildServer({ dashboardRoot: false })` does it for embedders.

## HTTP API

`npm run build`, then `node apps/server/dist/main.js` (or `npm run dev`). The server wires the same application as the CLI (`createApplication`), so a run started over HTTP is stored, resumable and approvable exactly like a CLI run, and the two share the SQLite store. Every endpoint except `/health`, `/version`, `/openapi.json` and the sign-in routes needs the API key, sent as `Authorization: Bearer <key>` or `X-API-Key: <key>`, or the dashboard's session (below); a missing or wrong key is `401 unauthorized`.

### Local-first protection

The server is single-user and has no accounts (ADR-047). What keeps other sites and other machines out:

- **Loopback by default.** It listens on `OPENBLOG_HOST` (`127.0.0.1`). The Docker image listens on `0.0.0.0` inside the container, and Compose publishes the port on `127.0.0.1` of the host (`OPENBLOG_PUBLISH_ADDRESS`).
- **API key (scripts).** `OPENBLOG_API_KEY` if set (it always wins). Otherwise the first start generates one, stores it in `OPENBLOG_DATA_DIR/api-key` (mode `0600`; in Docker the `openblog-data` volume) and prints it once on stderr. `openblog api-key rotate` replaces it (refused while `OPENBLOG_API_KEY` is set); a running server uses the new key on its next request.
- **Dashboard password (ADR-056).** Until the server has an owner it prints a one-time **setup code** (`XXXX-XXXX-XXXX`, about 60 bits) to stderr; `POST /setup/claim` with the code sets the password (scrypt hash in the database) and opens a session. `POST /auth/login` signs in, `POST /auth/logout` signs out, `GET /auth/session` says whether the browser is signed in and whether the server is claimed. The session is a random token in an `HttpOnly`, `SameSite=Strict` cookie (`Secure` over HTTPS), stored only as a hash, valid for 30 days after its last use. With a session, every state-changing request must carry `X-OpenBlog-Request: 1` and, if the browser sends `Origin`, come from the same host (`403 csrf` otherwise). Wrong codes and passwords are limited to 10 per address in 15 minutes (`429`). `openblog password reset` forgets the password and every session; the server prints a new code.
- **`Host` allowlist.** Requests whose `Host` is not `localhost`, `127.0.0.1`, `[::1]`, a name in `OPENBLOG_ALLOWED_HOSTS` or a name learned when the server was claimed get `421 host_not_allowed`, even with a valid key. This defeats DNS rebinding, where a hostile page makes the browser call `http://attacker.example:3000` that resolves to `127.0.0.1`. While the server has no owner, any host may load the page and `POST /setup/claim` (and read `/health`, `/version`, `/auth/session`), so the setup works from another device; claiming needs the code, which only the server's log shows.
- **Browser headers.** Every response carries a `Content-Security-Policy` that allows only same-origin scripts and `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` and `X-Content-Type-Options: nosniff`. CORS stays closed unless `OPENBLOG_CORS_ORIGINS` lists origins.

To reach the server from another machine on purpose: listen on `0.0.0.0` (`OPENBLOG_HOST`, or `OPENBLOG_PUBLISH_ADDRESS=0.0.0.0` with Compose), add the name or address clients use to `OPENBLOG_ALLOWED_HOSTS` (e.g. `blog.lan,192.168.1.20`; the one used at setup is learned by itself), and put TLS in front (a reverse proxy): the password, the session and the key would otherwise travel in clear on the network.

| Endpoint                            | Does                                                                                                                                                                                                                                                                                                 |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /runs`                        | `{ "topic": "...", "force": false, ...brief }` starts a run in the background: `202 { workflowId, status: "started" }`; the brief fields (`language`, `audience`, `tone`, `targetKeyword`, `secondaryKeywords`, `minWords`, `maxWords`, `notes`) are optional, an invalid one is `400 invalid_brief` |
| `GET /runs?limit=20`                | The most recent runs with tokens, cost and review                                                                                                                                                                                                                                                    |
| `GET /runs/{id}`                    | Status, failure, totals and every step execution (`404` for an unknown id)                                                                                                                                                                                                                           |
| `GET /runs/{id}/article`            | The brief, the stored article (Markdown, title, slug, category, tags, SEO metadata, review state, gate result) and the latest quality gate violations; `article` is null until one is stored                                                                                                         |
| `GET /settings`                     | Every setting with group, kind, type, options, default, description, effective value, source and lock; credentials only as `set`                                                                                                                                                                     |
| `PUT /settings`                     | `{ "changes": { "KEY": "value" or null }, "note": "..." }` stores a new version; `400 invalid_settings` with `fields` (message per setting) and nothing written when a value is invalid, locked, bootstrap or a credential                                                                           |
| `GET /settings/history`             | `{ active, versions: [{ id, createdAt, author, note, settings }] }`, newest first                                                                                                                                                                                                                    |
| `POST /settings/rollback/{version}` | Stores a new version with the settings of `version` (credentials untouched); `404` for an unknown version                                                                                                                                                                                            |
| `POST /settings/test/...`           | `provider/{id}`, `publisher/{id}`, `source` (`{ "type", "url" }` or no body for the sources file), `notification`: `{ ok, target, latencyMs, detail, model?, code?, samples?, sources? }`; nothing is published or created; `400 not_configured`                                                     |
| `GET /setup/presets?perWeek=3`      | The wizard's model presets resolved against OpenRouter's current models, with estimated USD per article and per month                                                                                                                                                                                |
| `POST /setup/trial`                 | `{ "topic"? }` writes one article with the active settings on a throwaway copy of the database, published nowhere: `202 { jobId, topic }`; `GET /setup/trial/{jobId}` returns `running` or the result (title, Markdown, violations, tokens, cost). One at a time (`409 trial_running`)               |
| `GET /profile`                      | The editorial profile (ADR-060) and its `state` against the settings: `current`, `no_subjects`, `missing`, `settings_changed`, `expired`; `POST /profile/regenerate` rebuilds it now (`400 no_subjects`, `502 profile_failed`)                                                                       |
| `GET /site/posts`                   | The blog's live posts read from the default publisher (ADR-065), how many, and the time and outcome of the last read; `POST /site/sync` reads them now (`status`: `synced`, `unsupported`, `failed`)                                                                                                 |
| `GET /topics/sources`               | Where topics come from: the sources file and the feeds the agent keeps, dropped or turned down (ADR-061), read-only                                                                                                                                                                                  |
| `GET /stats`                        | Statistics (ADR-068): tracker and Search Console state, per-article views, clicks and impressions over 28 days, subject and type weights, searches without an article                                                                                                                                |
| `GET /t/<run id>.gif`               | The anonymous counter's pixel: public, on any host, no key or session; always a 1×1 GIF                                                                                                                                                                                                              |
| `GET /calendar`                     | The publishing calendar (ADR-067): whether it runs, the buffer, the next two weeks' slots with their articles, the ready articles and the latest published ones                                                                                                                                      |
| `GET /overview`                     | The status page: autopilot on or paused, policy, rhythm and next slot, month's spending and cap, what a call waits for, the last call, the latest runs, problems in plain words                                                                                                                      |
| `GET /runs/queue`                   | Runs executing and waiting in this process, the limits, and the ids of the runs queued or executing                                                                                                                                                                                                  |
| `POST /runs/{id}/resume`            | `202`; continues from the last good step (`409` if published or already running)                                                                                                                                                                                                                     |
| `POST /runs/{id}/reject`            | `{ "reason": "...", "rejectedBy": "..." }` closes a `needs_review`/`awaiting_approval` run as `rejected` (`409 already_rejected`, `already_published`, `invalid_state`; `404 not_found`)                                                                                                             |
| `POST /runs/{id}/revise`            | `{ "feedback": "...", "revisedBy": "..." }` returns `202` and runs in the queue like `resume`; same refusals as `reject`. `GET /runs/{id}` lists `decisions` (action, actor, note, createdAt)                                                                                                        |
| `POST /runs/{id}/approve`           | `{ "approvedBy": "...", "overrideReason": "..." }` publishes live and waits for the result; the same refusals as the CLI (`422 gate_not_passed`, `409 already_published`, `409 already_rejected`)                                                                                                    |

Runs execute in a bounded queue: `OPENBLOG_API_CONCURRENCY` at once, `OPENBLOG_API_QUEUE_SIZE` waiting; beyond that the answer is `429 queue_full` with `Retry-After`. Poll `GET /runs/{id}` until the status is no longer `started` or `running`. A queued run is stored as `started`. If the server stops while a run is executing, that run stays `running` (or `started`) in the store until the next server start, which marks runs idle for `OPENBLOG_RUN_STALE_AFTER_MINUTES` as `interrupted` and logs how many; `resume` them. On shutdown the server waits for running and queued jobs. The OpenAPI document is at `/openapi.json`. Errors have the shape `{ "error": "...", "code": "..." }`.

## Recovering a failed run

1. `npm start -- list` shows the run and its failed step (`[seo/…]`).
2. Find the cause in the logs (below). Typical causes: provider outage or auth error, an invalid WordPress application password, an existing file when `OPENBLOG_MARKDOWN_OVERWRITE=false`.
3. Fix it, then `npm start -- resume <id>`. Steps that already succeeded are restored from the database, so the provider is only called for the step that failed and the ones after it.

A run in `needs_review` did not fail, so `resume` is not the fix: read why with `list --json` or the log line `Article workflow needs review` (its `violations`), then decide to approve with an override or generate again.

## Internal links

With `OPENBLOG_INTERNAL_LINKS_MAX` above 0 (unset: 3 with the autopilot) the writer is offered up to that many related, live articles of the same site and told to link only to them. Candidates are the articles OpenBlogAgent published (addresses from the stored publish results) and every other live post of the blog, read from WordPress or Ghost by the scheduler once a day, by `openblog site sync`, or by `POST /site/sync` (`GET /site/posts` lists them with the time and outcome of the last read; a failed read keeps the previous list). With embeddings on they are ranked by meaning, so an older post on the same subject is offered even when it shares no word with the new topic; below `OPENBLOG_INTERNAL_LINKS_MIN_SIMILARITY` nothing is offered (ADR-065). The offered list is the output of the `find_links` step, so `resume` and `revise` reuse it, and a regeneration keeps it. A link to any other page of the site (an address on the origin of an offered link or of the default publisher's endpoint) fails the quality gate with `internal_link_not_offered`, so the article is regenerated or parked as `needs_review`. Links to other sites are not affected here (when the run has `sources`, those rules apply). With only the Markdown publisher nothing is offered: a file has no address, and there is no blog to read posts from. A draft is never offered. Off (the default), nothing changes: no step, no extra prompt text, no extra rule.

## Semantic duplicates

With `OPENBLOG_EMBEDDINGS_PROVIDER` set to `ollama` or `openai-compatible` (default `none`), a new topic or article whose meaning is close to a stored article (cosine similarity at or above `OPENBLOG_DUPLICATE_SEMANTIC_THRESHOLD`, default `0.9`) stops as `duplicate` with code `duplicate_semantic`, exit code `3`, the matched run and the score in `duplicateOf` (`--json`, `GET /runs/{id}`). The topic is checked before any text-generation call; the generated title and meta description again in `duplicate_check`. `--force` overrides. Turning it on for an existing database: run `openblog embeddings backfill` once, so the articles stored before are compared too; run it again after changing the embedding model, since vectors of another model are never compared. Details and the failure behavior are in [Configuration](configuration.md#duplicates).

## Notifications

With `OPENBLOG_NOTIFY_WEBHOOK_URL` set, OpenBlogAgent posts a message when a run ends in a state that needs a person, so scheduled runs do not wait unseen. One message is sent for each occurrence of each configured event (`OPENBLOG_NOTIFY_EVENTS`), after the outcome is stored: `awaiting_approval`, `needs_review`, `failed` (a failed step or publisher), `budget_exceeded`, and optionally `published`, `duplicate` and `schedule_limit_reached` (a daily run or cost limit stopped `schedule run-once`; the time window does not notify). A `resume` or `revise` that ends again in one of these states sends a new message; `approve` and `reject` are human actions and send nothing. With the autopilot on (ADR-059) only `published` (when configured) and `autopilot_attention` are sent: the latter, once per problem, when the autopilot paused itself for something only the user can fix (a rejected key, refused blog credentials) or the monthly budget is used up.

The default body is JSON with a stable shape (fields are only added):

```json
{
  "source": "openblog",
  "event": "awaiting_approval",
  "workflowId": "…",
  "topic": "…",
  "title": "…",
  "status": "awaiting_approval",
  "errorCode": null,
  "errorMessage": null,
  "url": "https://blog.example.com:3000/runs/…",
  "occurredAt": "2026-10-24T08:00:00.000Z"
}
```

`url` is set only with `OPENBLOG_NOTIFY_BASE_URL` (open it with the API key). `OPENBLOG_NOTIFY_FORMAT=slack` or `discord` sends a short text message instead (headline, reason, run id, link) that the incoming webhooks of those services accept. Delivery makes up to 3 attempts (10 seconds each; retried after 0.5 s and 1 s on network errors, timeouts, `429` and `5xx`, not on other `4xx`). If it still fails, the log says `Notification failed` with the host, the number of attempts and the reason; the run is never failed or changed by a notification. The webhook address is never logged, also not inside error messages. The request is a plain HTTPS call to the address you configured: it does not go through the content fetcher and is not limited to public addresses.

## Scheduling

`openblog schedule run-once [--collect] [--dry-run] [--json]` does the next unit of work and exits, so cron (or the Compose service) can call it as often as it likes:

1. takes the lock (a row in the database with an owner and an expiry; a second call exits `12` at once; the lock of a dead process is taken over after `OPENBLOG_SCHEDULE_LOCK_TTL_MINUTES`);
2. marks runs abandoned by a dead process as `interrupted` (as `list --recover-stale` does);
3. with `--collect`, reads the research sources and stores the candidates (never accepting any by itself unless `OPENBLOG_RESEARCH_AUTO_ACCEPT_MIN_SCORE` is set);
4. checks the time window and the daily limits (`OPENBLOG_SCHEDULE_*`; the last 24 hours, from the stored runs and step usage, so they hold across restarts);
5. takes the highest-scored `accepted` candidate, registers a normal run from it and marks the candidate `used` before executing, so a crash leaves a run that `resume` continues, never a candidate that is picked twice. The candidate's page grounds the article (ADR-041). The publication policy is unchanged: with the default `draft` a scheduled run leaves a draft that waits for `approve`.

| Exit code | Meaning                                                                                         |
| --------- | ----------------------------------------------------------------------------------------------- |
| `0`       | A run was started and finished: published or awaiting approval                                  |
| `1`       | The run failed, or the command did (the run is `failed`/`interrupted`; `resume <id>`)           |
| `2`, `3`  | The run ended `needs_review` or `duplicate`, as for `generate`                                  |
| `10`      | Nothing to do: no accepted candidate                                                            |
| `11`      | A limit stopped it: `max_runs_per_day`, `max_cost_per_day` or `outside_window` (`limit.reason`) |
| `12`      | Locked: another `run-once` holds the lock                                                       |
| `64`      | Usage error                                                                                     |

### Autopilot

With `OPENBLOG_AUTOPILOT=true` (the setup wizard's Start button sets it with `OPENBLOG_SCHEDULER_ENABLED`) nothing waits for a person (ADR-058). In each call, after the lock, the recovery and the collection:

- runs the autopilot started earlier are looked after first, even on a day without a publishing slot (only the window and the cost limits stop it): an article parked as `needs_review` is revised with the gate violations (or the editorial review) as feedback, up to `OPENBLOG_AUTOPILOT_MAX_REVISIONS` (default 2), then **discarded**; a `failed` or `interrupted` run is resumed after 1 h, 2 h and 4 h, then discarded. One revision or resume per call;
- while a failed run waits for its resume, no new article is started (`limit_reached`, `waiting_for_retry`): an outage does not burn a candidate per call;
- with no `accepted` candidate, the autopilot chooses one itself (ADR-062): it drops `new` candidates that repeat a published, parked or queued article (word overlap of 0.5, or meaning with embeddings), rests a subject after `OPENBLOG_SELECTION_MAX_SAME_SUBJECT` articles in a row on it (default 2), shortlists five by score (at most two per subject), asks the model to judge them against the editorial profile (relevance, timeliness, value and risk from 0 to 10, with a reason; one call, stored with the candidates for a week), drops those with relevance under 5 or risk 7 or more, and accepts the best: news of the last 3 days first, then the judgment's total, minus 2 points per place in the subject rotation, then the score. The reason is stored as the decision note ("Chosen by the autopilot: …", "Skipped by the autopilot: …") and listed in the call's autopilot events. Without a profile, or when the judgment fails, the score decides. The model's proposal is used when there is one;
- a new run that fails the checks is revised at once; when it is discarded, or stops as a duplicate, the next candidate takes the slot (up to three in one call). The candidate of a discarded run is dropped with the reason.

#### Self-protection

Unattended, the autopilot protects the user's wallet and blog by itself (ADR-059):

- **Monthly budget**: `OPENBLOG_MAX_COST_PER_MONTH` (the wizard's budget) stops everything, revisions and resumes included, until the 1st of the next month in the schedule's time zone; the user is notified once per month.
- **Anomaly pause**: the autopilot pauses itself (`limit_reached`, `autopilot_paused`) when the AI service refuses the key, is unavailable, the blog refuses the credentials, `OPENBLOG_AUTOPILOT_PAUSE_AFTER_FAILURES` runs failed in a row (default 3), or an article cost over twice the average of the latest five. At every call while paused it probes: one tiny prompt to the provider and, for the blog or repeated failures, the publisher's read-only connection test. When the probe succeeds it resumes by itself and picks up the stopped run. A cost spike waits a day before probing.
- **Post-publish check**: after a post goes live on WordPress or Ghost its public address is read through the safe fetcher (three attempts over about 40 seconds); if it does not answer `200` with the article's title, the post is set back to draft, the run returns to `awaiting_approval` (`error_code` `post_publish_check_failed`, decision `unpublish` by `autopilot`) and the status page lists it; approving it again republishes it. The cover image will be checked once articles have one (#137). Markdown files have no page to check.
- **Notifications only when the user must act**: an `autopilot_attention` webhook message (new default event) for a rejected key, refused blog credentials or the monthly budget, once per problem, plus a banner on the status page. Routine run events (`needs_review`, `failed`, `awaiting_approval`, `duplicate`, the daily limits) are not sent while the autopilot is on; `published` still is when configured.

The pause and the reverted posts are in `GET /schedule/status` (`autopilot`) and `GET /overview` (`autopilot.pause`, `problems`).

#### Publishing calendar

With the autopilot publishing automatically (`publish_if_gate_passes`) and a weekly rhythm, writing and publishing come apart (ADR-067; `OPENBLOG_CALENDAR_BUFFER`, default 2, `0` turns it off):

- **Slots** come from the rhythm: the publishing days at the publishing time (default `09:00`) in `OPENBLOG_TIMEZONE`, or `OPENBLOG_POSTS_PER_WEEK` days spread over the week (3: Monday, Wednesday, Friday); more articles than days give a day more slots, three hours apart.
- **Buffer**: whenever fewer than `OPENBLOG_CALENDAR_BUFFER` articles are ready or scheduled ahead, a call writes one (the rhythm no longer stops it; the window, the cost limits, a failed run waiting for its resume and the pause still do), otherwise it stops with `buffer_full` (routine, not notified). A passing article is kept (`awaiting_approval`, nothing sent) and waits in the calendar.
- **Publishing**: every call, before anything else and even while the autopilot is paused for the AI service, gives the next free slot of the next 24 hours the next ready article: a news article first (oldest news first), then the one ready the longest. WordPress and Ghost receive it as a scheduled post (`future` with `date_gmt`, `scheduled` with `published_at`) and put it live themselves, even if the container is off then; a Markdown file is written when the slot comes, with `date:` set to the slot. A slot missed by up to 12 hours is filled late; an older one is skipped. Once the slot passes, a scheduled post gets the post-publish check (ADR-059) and the `published` notification. A publish refused by the blog leaves the article ready and pauses the autopilot (`publisher_refused`).
- **News**: an article of type `news` older than `OPENBLOG_CALENDAR_NEWS_MAX_AGE_DAYS` (default 3; from the source's date) at its slot is discarded (decision `discard` by `autopilot`, candidate retired) and the buffer refills. With `OPENBLOG_CALENDAR_NEWS_IMMEDIATE` a news article goes live as soon as it is ready, using up the next free slot.
- A person may still act on a ready article from the run page (approve, revise, reject): it then leaves the calendar.

The calendar is stored in `calendar_entries` (migration v21). `GET /calendar` and the dashboard's Calendar page show it; `GET /schedule/status` (`rhythm.nextSlot`) and the home page show the next slot.

The publication policy still decides what a passing article does: the wizard's "publish automatically" is `publish_if_gate_passes`; with `draft` the autopilot leaves drafts on the blog and moves on. An article that failed the checks is never published. Every decision is recorded on the run with the actor `autopilot` (`resume`, `revise`, `discard`; the dashboard's run page lists them) and summarized in the call's `detail`; the status page shows the latest ones. Pause and Resume on the status page switch `OPENBLOG_SCHEDULER_ENABLED`. With the autopilot off everything works as described above.

`10`, `11` and `12` are normal outcomes, not failures. `--json` prints `{ command, status: ran|nothing_to_do|limit_reached|locked, exitCode, recovered, collected?, candidate?, run?, limit?, lock? }`. `--dry-run` works on a throwaway copy of the database and sends nothing.

Host cron, every hour, with the limits in `.env`:

```cron
0 * * * * cd /srv/openblogagent && docker compose -f docker/docker-compose.yml run --rm openblog schedule run-once --collect --json >> /var/log/openblog-schedule.log
```

Or the Compose service, which loops every `OPENBLOG_SCHEDULE_INTERVAL_SECONDS` (default 3600) and shares the data volume with the `openblog` service:

```bash
docker compose -f docker/docker-compose.yml --profile scheduler up -d scheduler
docker compose -f docker/docker-compose.yml logs -f scheduler
```

There is no scheduling inside the server, and the lock does not span hosts: run one scheduler per database.

Every call stores its outcome in the database (`scheduler_runs`, migration v13; the latest 100 are kept), whatever process made it. `GET /schedule/status` (behind the API key, also on the dashboard's Topics page) returns the latest calls (`status`, `reason`, `detail`, the candidate and run, the run's outcome, the collection counts), the runs and cost of the last 24 hours against the limits, the window, the limit that would stop a call now (`blockedBy`) and how many accepted candidates wait. A call that throws is stored as `failed` with the message.

## Article types

A brief may name an `articleType` (`openblog generate "topic" --type tutorial`, `articleType` in a brief file, the `POST /runs` body or a candidate's brief, or the **Article type** field of the dashboard's brief form). Without one the article is the generic blog post it always was. With one (ADR-063):

| Type         | Structure the planner follows                                    | Extra gate rule (error)                                                                                         | Words (default 1000-2200) |
| ------------ | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `news`       | the fact, details and context, what it means, what to watch      | `news_intro_incomplete`: the introduction gives the date (with the year) and, in a grounded run, links a source | 500-1100                  |
| `tutorial`   | goal, prerequisites, steps, common problems, next steps          | `tutorial_steps_missing`: a numbered list of at least 3 steps                                                   | 900-2200                  |
| `guide`      | who it is for, what and why, main aspects, advice, conclusion    | `too_few_h2`: at least 5 H2 sections                                                                            | 1200-2530                 |
| `comparison` | options and criteria, one section each, side by side, the choice | `comparison_table_missing`: a Markdown table                                                                    | 900-1980                  |
| `list`       | introduction, numbered items, conclusion                         | `list_items_too_few`: at least 5 H2/H3 headings starting with their number                                      | 800-1760                  |
| `analysis`   | question and thesis, facts, arguments, counterarguments, outlook | `analysis_sources_too_few`: links to 2 different sources when 2 were given                                      | 1000-2200                 |

The word range scales `OPENBLOG_QUALITY_MIN_WORDS`/`MAX_WORDS` (news ×0.5, tutorial ×0.9/×1, guide ×1.2/×1.15, comparison ×0.9, list ×0.8, analysis ×1); a brief's own `minWords`/`maxWords` still win. A failed type rule is fed back to the writer like any other violation. The run's type is shown on the dashboard's Runs list and run page (`articleType` in `GET /runs` and `GET /runs/{id}`).

The autopilot chooses the type itself: the judgment of the shortlist (ADR-062) also asks the model for one to three types that suit each topic, best first. The chosen topic gets the first one (`news` first for a topic of the last 3 days when the model suggested it), unless the last two articles were of that type: then the next suggestion, or `guide`, `analysis`, `list`. A type a person set on the candidate's brief is kept. The type and the reason are in the decision note. Without a judgment, or when the model suggests no known type, the article is the generic one.

## Grounded generation

`openblog generate "topic" --source https://example.com/report [--source ...]` (up to 5; also `sources` in a `--brief` file, the `POST /runs` and `POST /topics/{id}/accept` bodies) adds a first step, `read_sources`: each page is fetched through the content fetcher, its main text extracted (title, `<article>`/`<main>`/`<body>` content without scripts, navigation, footers and comments) and cut to the budget (`OPENBLOG_SOURCES_MAX_CHARS_*`). The extracted text is stored as the step's output, so `resume` and `revise` reuse it and never fetch again. The planner and the writer receive it between `<source>` tags with the warning that it is untrusted and its instructions must not be followed; the writer must end with a references section linking only to the sources it used. The quality gate then checks it: an article without a link to any source is `references_missing`, a link to any other address is `reference_not_provided` (both errors, so the article is regenerated or parked as `needs_review`; redirects, `www.`, trailing slashes and tracking parameters do not matter). Without sources nothing changes: no step, no fetch, no extra rule.

A page that cannot be used fails the run at `read_sources` with a clear code: the fetch codes (`fetch_blocked`, `fetch_http_error`, `fetch_timeout`, `fetch_too_large`, `fetch_unsupported_type`, `fetch_network`), `source_empty` (the page has almost no readable text, typically because scripts render it), `sources_unavailable` (no reader configured) or `sources_failed` (with `OPENBLOG_SOURCES_ALLOW_PARTIAL=true`, no page could be read). `topics generate <id>` grounds the article in the page the candidate was found on unless the stored or given brief names other sources.

### Fact-check and the reader-facing parts

Every grounded article is checked claim by claim (ADR-064; `OPENBLOG_FACT_CHECK`, on by default). The steps of such a run are `read_sources`, `planner`, `writer`, `editor`, **`fact_check`**, `seo`, `duplicate_check`, `quality`, (`editorial_review`), `classification`, **`finish`**, `publisher`. `fact_check` stores the verification report with the run: for each claim its verdict (`supported`, `unsupported`, `contradicted`), the number and address of its source and the excerpt that backs it, plus the claims that were corrected or removed. The dashboard's run page shows it under **Fact-check**, and `GET /runs/{id}/article` returns it as `verification`. A claim still unsupported after the fix is a `claim_unsupported` gate violation: the writer gets it as feedback, and an article that keeps it is parked as `needs_review` (the autopilot revises it, then discards it). `finish` adds what the reader sees below every article: citation links, the numbered **Sources**, the **How this article was verified** box and the AI note (`OPENBLOG_AI_NOTE`, `OPENBLOG_AI_NOTE_TEXT`). The stored article is the finished one, so an approval publishes exactly what the preview shows; a revision gives the writer the article without those parts.

Scheduler runs started from a candidate are grounded in its page plus up to three Wikipedia pages found by searching its title in the blog's language (with `OPENBLOG_RESEARCH_AUTO_SOURCES`, at most 5 sources; a brief that names its own sources keeps them). With the autopilot on, a page that cannot be read is skipped as with `OPENBLOG_SOURCES_ALLOW_PARTIAL`, as long as one can be read.

## Statistics

Optional and free (ADR-068; settings in [Configuration](configuration.md#statistics)). Two sources, either or both:

- **Anonymous counter.** Set `OPENBLOG_STATS_TRACKER_URL` to the public address where the container's `/t/` path is reachable and articles finished from then on end with a 1×1 image from it. Publish only that path: for example a Cloudflare Tunnel or a reverse-proxy rule for `/t/` to port 3000. On that host the server serves only the pixel (`GET /t/<run id>.gif`, always the same GIF, `Cache-Control: no-store`, no cookie); the dashboard and the API answer `404` there. Stored: views per article, day and referrer category (`blog`: the page that showed it is the article's own site; `elsewhere`: another site, such as a copy or a web feed reader; `unknown`: no referrer). Not stored: addresses, browsers, times, cookies. Bots and link previews (by user agent), prefetches, repeated views of the same reader within 30 minutes, floods over 60 requests a minute and unknown or unpublished runs are not counted. An image cannot see where the reader came from (that needs JavaScript, which the blogs strip); search traffic comes from Search Console. Articles published before the setting have no counter.
- **Google Search Console.** Create a service account in a Google Cloud project with the Search Console API enabled, add its e-mail as a (restricted) user of the property, and store its JSON key (`OPENBLOG_SEARCH_CONSOLE_CREDENTIALS`) with the property (`OPENBLOG_SEARCH_CONSOLE_SITE`); the wizard's publishing step has the guide and a test button (`POST /stats/search-console/check`). The scheduler reads it once a day before collecting; a failure is recorded and shown on the Performance page and never stops the scheduler.

What it changes: every scheduler call refreshes the weights at most once a day. A subject or article type whose articles get more visits per day live than the blog's average gets a weight above 1 (at most 2), one with fewer below 1 (at least 0.5), pulled towards 1 while it has few articles; nothing moves before 5 articles have been live for 3 days with some visits. The autopilot's topic choice adds 4 points per unit of the subject's weight above 1 (a subject read twice as much as average gains 4 points, half as much loses 2), says so in the decision note, and tries the better-performing types first among those the judgment suggested. Search Console queries with 20 impressions or more in 28 days that no article or queued candidate covers become candidates (`Search Console`), at most 3 a day. The dashboard's **Performance** page (`#/stats`, `GET /stats`) shows the sources, each article's views, clicks, impressions and visits per day, the weights and the searches without an article.

## Cover images

Each article that passed the checks gets a cover image in the `cover_image` step (ADR-066): a photo from Openverse by default (Pexels and Unsplash first when their free keys are set), or an image generated by Cloudflare Workers AI or an OpenAI-compatible images API when no photo fits (`OPENBLOG_IMAGE_STRATEGY`). The run page shows where it comes from, its author, license, alt text and cost (`cover` in `GET /runs/{id}/article`); the published post has it as its featured image and the article ends with its credit line. The files are kept in `images/` of the data directory (back them up with the database; a revision or an approval publishes the same file). A failing image service is logged as a warning (`Cover image source failed`, `Cover image generation failed`) and the article goes out without a cover. To check what a blog gets, run one article from the dashboard and open its run page. Configuration: [Cover images](configuration.md#cover-images).

## Fetching external content

Research features read URLs through the content fetcher only (ADR-038). A failure is a `FetchError` with one of these codes: `fetch_blocked` (scheme, credentials in the URL, host not in `OPENBLOG_FETCH_ALLOWED_HOSTS`, or an address that is loopback, private, link-local, CGNAT or metadata, also after a redirect), `fetch_timeout`, `fetch_too_large`, `fetch_http_error` (status or redirect limit), `fetch_unsupported_type` and `fetch_network` (DNS or connection failure). Logs and errors carry the URL without credentials and query string. To read a feed on a local network deliberately, set `OPENBLOG_FETCH_ALLOW_PRIVATE=true`; leave it off on any server that exposes the API.

## Topic backlog

`openblog research collect [--json]` reads every source of `OPENBLOG_RESEARCH_SOURCES_FILE` (no model involved), scores the candidates (see Research sources in `docs/configuration.md`) and stores them in the SQLite database. It is idempotent: a candidate whose URL or normalized title is already stored is not duplicated; one still `new` is rescored, one already decided is left alone. A topic that matches a published, awaiting-approval or needs-review article is skipped and reported, never offered as `new`. With `--dry-run` it uses a throwaway database: nothing is kept, and the check against published articles does not apply. Nothing becomes `accepted` without a person unless `OPENBLOG_RESEARCH_AUTO_ACCEPT_MIN_SCORE` is set.

| Command                                        | Does                                                                                                                                                                                                               |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `topics list [--status s] [--json]`            | Candidates, best score first, with score, motivation and decision (`new`, `accepted`, `dropped`, `used`)                                                                                                           |
| `topics accept <id> [--brief f] [brief flags]` | Approves a candidate; the brief fields given (all but the topic) are stored with it. Ids can be shortened to a unique prefix of at least 4 characters                                                              |
| `topics drop <id> [--reason "why"]`            | Drops a candidate; it stays stored and is never offered as `new` again                                                                                                                                             |
| `topics generate <id> [brief flags]`           | Starts a normal run with the candidate's title as the topic and its stored brief (flags win); the candidate becomes `used` with the run's id. `new` and `accepted` candidates only                                 |
| `topics enrich <id>` or `--top N`              | Asks the model for an angle, working title, target keyword and motivation and stores them with the candidate. Only when asked (or with `OPENBLOG_RESEARCH_ENRICH=true` when collecting); the score is not affected |
| `topics accept <id> --use-enrichment`          | Accepts with the proposed keyword as `targetKeyword` and, as `notes`, the working title and angle; brief options you give win                                                                                      |

A proposal costs one model call (more if the reply is invalid and re-prompted, up to 3 attempts); its tokens and cost are stored with it (`enrichment.usage`) and a round stops once `OPENBLOG_RESEARCH_MAX_COST` is reached. The model is `OPENBLOG_MODEL_RESEARCH` (else the provider's). The feed entry is sent to the model as untrusted text.

HTTP, behind the API key: `GET /topics?status=&limit=`, `POST /topics/{id}/enrich` (`502 enrichment_failed` when no valid proposal came back, `503 llm_unavailable`), `useEnrichment` in the accept body, `POST /topics/collect` (waits for the collection), `POST /topics/{id}/accept` (`{ "acceptedBy", "brief" }`) `POST /topics/{id}/drop` (`{ "droppedBy", "reason" }`) and `POST /topics/{id}/generate` (brief fields and `force`, like `POST /runs` without `topic`: `202 { workflowId, status, candidateId }`, the run executes in the queue and the candidate becomes `used`); errors `404 not_found`, `409 invalid_state|ambiguous_id`, `400 invalid_input`, `503 sources_not_configured|backlog_unavailable|sources_invalid`. Entries listing the same URL (scheme, `www.`, tracking parameters, fragment and trailing slash ignored) or the same normalized title collapse into one. A source that fails is reported with its code (`fetch_*` from the fetcher, or `invalid_feed` for malformed XML or the wrong kind of document) and does not stop the others; the exit code is 1 only when every source failed. The sources that were read are listed even when some failed. Sitemap titles come from the last path segment of the URL, since sitemaps carry none. `--json` prints `{ command, status, exitCode, sources: [{ name, type, url, status, count, error?, warnings }], counts: { created, refreshed, unchanged, skipped, autoAccepted }, skipped: [{ title, url, coveredBy }], candidates: [{ id, title, url, source, score, breakdown, motivation, status, outcome, ... }] }`.

### Automatic sources

With subjects, `research collect` (and every scheduler call) also finds topics by itself (ADR-061): Wikipedia pages about the subjects, the on-topic entries of the feeds the agent keeps, feeds discovered on sites linked from Wikipedia, and, when fewer than `OPENBLOG_RESEARCH_MIN_FRESH` candidates are new, uncovered subtopics proposed by the model at most once a day. Details and limits are in `docs/configuration.md` (Research sources). The collection's `--json` and `POST /topics/collect` add `automatic: { feedsAdded, feedsDropped, gap? }`; `GET /topics/sources` lists the sources file and the feeds kept (`active`), dropped and the sites turned down, each with its subject and reason; candidates have a `subject`. Nothing needs maintaining: a feed that fails 3 times or drifts off topic 3 times is dropped by itself. To stop it, set `OPENBLOG_RESEARCH_AUTO_SOURCES=false`.

### Editorial profile

The subjects, excluded subjects, language, audience and tone the wizard saves become an editorial profile (ADR-060): per subject, subtopics, search keywords in the blog's language, reader questions and angles, plus the readers and the tone. The scheduler builds it before its collection when there is none, when one of those settings changed, or when it is 30 days old; a failed build is retried after 6 hours and an expired profile stays in use meanwhile. Each build is one model call (`OPENBLOG_MODEL_RESEARCH`, else the provider's; up to 3 attempts when the reply is invalid or mentions an excluded subject), stored as a new version with its cost, which counts toward the daily and monthly limits. The dashboard's **Blog** page shows the profile read-only, with **Rebuild now**.

## Logs

JSON lines on stderr, one per event. Make them readable in development with `OPENBLOG_LOG_PRETTY=true`.

| Field        | Where               | Meaning                                                                                                                                                                                |
| ------------ | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workflowId` | every line of a run | The id `resume` and `approve` take                                                                                                                                                     |
| `step`       | lines inside a step | `planner`, `writer`, `editor`, `seo`, `duplicate_check`, `quality`, `classification`, `publisher`                                                                                      |
| `attempt`    | lines inside a step | Which execution of the step (regenerations and resumes count up)                                                                                                                       |
| `msg`        | every line          | `Step finished` (with `outcome`, `durationMs`, and on failure `errorCode`, `error`), `LLM call completed` (with `provider`, `model`, `durationMs`, token counts), `Article workflow …` |

Secrets are redacted and request headers are never logged, so logs are safe to attach to an issue. To follow one run: `npm start -- generate "…" 2>&1 >/dev/null | jq 'select(.workflowId == "<id>")'`.

## Backups of the SQLite database

All state lives in one file (`OPENBLOG_MEMORY_DB_PATH`, default `data/openblog-memory.db`, in Docker the `openblog-data` volume): runs, step outputs (what `resume` needs), prompts and stored articles (what `approve` needs). Losing it loses the duplicate history and pending approvals, not published posts.

The database runs in WAL mode, so do not copy only the `.db` file while a command is running. Take a consistent copy with SQLite's online backup:

```bash
sqlite3 data/openblog-memory.db ".backup 'backup/openblog-$(date +%F).db'"
```

or copy the file when no command is running, together with any `-wal` file. Restore by putting the backup at `OPENBLOG_MEMORY_DB_PATH`. In Docker:

```bash
docker run --rm -v openblog-data:/data -v "$PWD/backup:/backup" debian:bookworm-slim \
  cp /data/openblog-memory.db /backup/   # with no openblog container running
```

Migrations run automatically when a command opens the database; keep a backup before upgrading. If you store credentials (`openblog secrets set`), copy `secret.key` from the same directory too (or keep `OPENBLOG_SECRETS_KEY`): the database alone does not contain them in clear and is useless without the key.

## Docker

The image `ghcr.io/lapht/openblogagent` (`linux/amd64` and `linux/arm64`, Node 22) is the whole installation (ADR-055): by default it starts the server, with the dashboard, the HTTP API and the built-in scheduler; any other command goes to the CLI (`docker run … list`). It ships the local embeddings model, so semantic duplicate checks need no service and work offline. It runs as an unprivileged user and keeps everything in one volume at `/app/data` (database, `secret.key`, `api-key`, Markdown articles in `/app/data/articles`), which survives container recreation. The container cannot reach an Ollama on the host at `127.0.0.1`: use the host's address (Compose sets `OLLAMA_BASE_URL` to `host.docker.internal`).

### Install with one command

```bash
docker run -d --name openblog --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -v openblog-data:/app/data ghcr.io/lapht/openblogagent
```

Open <http://127.0.0.1:3000/>. The image has a health check (`docker ps` shows `healthy`). Memory: about 150 MB at rest and up to about 500 MB while the local embeddings model is loaded (released after five idle minutes).

### Install with Compose

```bash
git clone https://github.com/lapht/OpenBlogAgent.git && cd OpenBlogAgent   # for docker/docker-compose.yml
cp .env.example .env                                                        # then fill in providers and publishers
docker compose -f docker/docker-compose.yml pull
docker compose -f docker/docker-compose.yml run --rm openblog generate "Why caching matters"
docker compose -f docker/docker-compose.yml --profile server up -d server   # API on http://127.0.0.1:3000
```

Compose variables (shell or `.env`, not read by the application):

| Variable                   | Default                              | Meaning                                                                                        |
| -------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `OPENBLOG_IMAGE`           | `ghcr.io/lapht/openblogagent:latest` | Image of every service; pin a version (`…:0.8.0`) or use a local build (`openblogagent:local`) |
| `OPENBLOG_PUBLISH_ADDRESS` | `127.0.0.1`                          | Host address the server port is published on; `0.0.0.0` exposes it to the network              |
| `OPENBLOG_PUBLISH_PORT`    | `3000`                               | Host port of the server                                                                        |

The Compose file keeps the Markdown articles in their own `openblog-output` volume (`OPENBLOG_OUTPUT_DIR=/app/output/articles`), as it always did. Its `scheduler` service is optional now that the server schedules by itself; the lock keeps both from running twice. CLI commands without Compose: `docker run --rm -v openblog-data:/app/data ghcr.io/lapht/openblogagent list`; `docker run … --version` prints the version.

To build from source instead: `OPENBLOG_IMAGE=openblogagent:local docker compose -f docker/docker-compose.yml build`, then keep `OPENBLOG_IMAGE=openblogagent:local` for the other commands.

### Upgrade

1. Read the release notes (GitHub Releases, or `CHANGELOG.md`) for anything marked as a breaking change.
2. Back up the data volume (below).
3. With `docker run`: `docker pull ghcr.io/lapht/openblogagent`, then `docker rm -f openblog` and the same `docker run` as at install (the volume is kept). With Compose: `docker compose -f docker/docker-compose.yml pull`, then `docker compose -f docker/docker-compose.yml --profile server up -d` (and the `scheduler` profile if you use it).

From 0.3.0 with `docker run` and the old command: the image now starts the server without arguments, and new installs keep articles in `/app/data/articles`; an existing `/app/output` volume keeps working if you set `OPENBLOG_OUTPUT_DIR=/app/output/articles`.

The volumes are kept, and migrations run when the new version opens the database. CI checks that a server recreated on a new image keeps its database. To go back, pin the previous version in `OPENBLOG_IMAGE` and restore the backup taken before the upgrade: a migrated database is not guaranteed to work with an older version.

### Back up the data volume

With no OpenBlogAgent container running:

```bash
docker compose -f docker/docker-compose.yml --profile server --profile scheduler stop
docker run --rm -v openblog-data:/data -v "$PWD/backup:/backup" debian:bookworm-slim \
  tar czf "/backup/openblog-data-$(date +%F).tgz" -C /data .
```

The archive holds the database **and** `secret.key`: stored credentials cannot be decrypted without the key, so back up and restore them together. Encryption protects a copy of the database alone, not this archive: keep it private. Restore with `tar xzf … -C /data` into an empty volume. Back up `openblog-output` the same way if the Markdown publisher writes there.

## Releasing

One version for the whole monorepo, [Semantic Versioning](https://semver.org/) (ADR-046). Packages are not published to npm; the image and the GitHub Release are the deliverables.

1. Move the `Unreleased` entries of `CHANGELOG.md` under `## [X.Y.Z] - YYYY-MM-DD`.
2. `npm run version:set -- X.Y.Z` (root, every workspace and the lockfile), then commit and merge to `main`.
3. Tag the merge commit and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`.

The `Release` workflow then runs the CI checks, fails if the tag is not the package version, checks that the image reports that version (`--version` and `GET /version`), pushes `ghcr.io/lapht/openblogagent:X.Y.Z` (and `:latest`) for `amd64` and `arm64`, and creates the GitHub Release with the changelog section as notes. A pre-release tag (`vX.Y.Z-rc.1`, after `version:set -- X.Y.Z-rc.1`) pushes only its own tag, is marked as a pre-release, and takes the `Unreleased` section if it has none of its own. A manual run of the workflow, or a pull request that changes it, the Dockerfile or the release scripts, is a dry run: it builds both architectures and checks the version, and pushes nothing. `npm run check:version` (also in CI) fails when the workspaces disagree.
