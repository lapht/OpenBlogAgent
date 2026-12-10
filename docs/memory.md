# Memory and Persistence

This document explains how persistent memory works in OpenBlogAgent.

## Goals

- Persist workflow executions across runs.
- Persist planner and writer prompts for auditability.
- Persist generated article artifacts and publish metadata.
- Detect duplicate topics without coupling agents to database code.

## Design Constraints

- Agents never read or write the database directly.
- Persistence is handled in `@openblog/storage` through repositories and `MemoryService`.
- Workflow orchestration in `@openblog/graph` interacts with memory through an interface, not a DB client.

## Components

### Database Layer

- `SQLiteDatabaseConnection` creates and manages the SQLite connection.
- `runStorageMigrations` creates tables and indexes.

### Repository Layer

- `WorkflowRepository`: workflow lifecycle records (`started` → `running` → `published` | `needs_review` | `failed`, plus `failed_step` and `error_code`).
- `TopicRepository`: normalized topic history and duplicate lookup.
- `PromptRepository`: planner/writer prompts associated with a workflow.
- `ArticleRepository`: final article payload and publication metadata.

### Service Layer

`MemoryService` orchestrates repositories and exposes use-case methods:

- `beginWorkflow(...)`
- `savePrompt(...)`
- `markRunning(...)`
- `finishWorkflow(...)` (final status plus the generated article, also for a failed publish)
- `failWorkflow(...)`

### Integration Layer

- CLI creates a SQLite-backed memory handle via `createSQLiteMemoryService(...)`.
- Workflow receives `memoryService` as an optional dependency.
- Workflow nodes call memory service methods during execution.

## Database Schema

Migrations are numbered, run in one transaction each and tracked by `PRAGMA user_version` (`packages/storage/src/database/migrations.ts`; never edit a released one, append). Tables:

| Table                | Holds                                                                                                             | Since   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- | ------- |
| `workflows`          | One row per run: topic, status, duplicate flags, failed step and error, metadata (brief, force), settings version | v1      |
| `topics`             | Normalized topics with the first run and a hit counter (exact topic duplicates)                                   | v1      |
| `prompts`            | Planner and writer prompts per run                                                                                | v1      |
| `articles`           | One per run: Markdown, edited text, SEO, category, tags, publish result, review state, approval                   | v1–v3   |
| `workflow_steps`     | Every step execution: status, attempt, output or error, usage and cost, model, prompt hash                        | v2–v7   |
| `workflow_decisions` | Reject and revise decisions: action, actor, note                                                                  | v6      |
| `topic_candidates`   | The research backlog: candidate, score and breakdown, motivation, status, brief, enrichment                       | v8, v10 |
| `scheduler_locks`    | Named locks with owner and expiry                                                                                 | v9      |
| `settings_versions`  | Stored runtime settings, one row per version                                                                      | v11     |
| `secrets`            | Credentials encrypted with AES-256-GCM                                                                            | v12     |
| `scheduler_runs`     | The outcome of the last 100 `schedule run-once` calls                                                             | v13     |
| `embeddings`         | Vectors (float32 BLOB) per article or candidate and model, with the text hash                                     | v14     |

## Duplicate Detection

`MemoryService.beginWorkflow` normalizes the topic (trim, lowercase, collapsed spaces) and marks the run as a duplicate when a **published** run has the same normalized topic; the workflow then stops before any provider call unless forced. After SEO, `findDuplicateArticle` looks for a stored article of another run (published, awaiting approval or needs review) with the same slug or title, and with embeddings on, `EmbeddingStore.articleVectors` returns the vectors of the same model for a cosine comparison in code. The policy is described in [Concepts](concepts.md#duplicates).

## Workflow Lifecycle Persistence

1. `beginWorkflow` stores the run (`started`) with its brief and settings version.
2. The run is marked `running`; every step execution is stored by `recordStep`, which is what `resume` replays.
3. `finishWorkflow` stores the outcome and the article: `published` only if the publisher confirmed, `awaiting_approval`, `needs_review` (gate failed after the allowed regenerations), or `failed` with the publisher's error code, keeping the article so it can be retried.
4. A step that throws stores `failed` with the step and error code (`failWorkflow`); `markDuplicate` stores `duplicate`.
5. `beginApproval` / `completeApproval`, `rejectWorkflow` and `recordRevision` record the human decisions; `recoverStaleRuns` marks abandoned runs `interrupted`.

## Configuration

Environment variable for DB path:

- `OPENBLOG_MEMORY_DB_PATH` (optional)

Default when not provided:

- `data/openblog-memory.db` (resolved from current working directory)

## Example Query Snippets

Latest workflows:

```sql
SELECT id, name, topic, status, is_duplicate, started_at, completed_at
FROM workflows
ORDER BY started_at DESC
LIMIT 20;
```

Prompts for one workflow:

```sql
SELECT prompt_type, content, created_at
FROM prompts
WHERE workflow_id = ?
ORDER BY created_at ASC;
```

Duplicate topic hotspots:

```sql
SELECT normalized_topic, first_topic, hit_count, last_seen_at
FROM topics
ORDER BY hit_count DESC, last_seen_at DESC
LIMIT 20;
```

## Tests

`tests/unit/memory-service.test.ts` covers the run lifecycle, prompts, topic duplicates and article persistence; `tests/unit/storage-migrations.test.ts` upgrades databases from older versions (including ones created before versioning) and checks concurrent openers; the backlog, scheduler, settings, secrets and embeddings stores have their own tests.
