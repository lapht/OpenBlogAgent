# @openblog/storage

SQLite persistence (better-sqlite3): versioned, transactional migrations and the stores built on them (ADR-014).

## Public API

- `createSQLiteMemoryService`: opens the database, runs migrations, returns the memory service and the stores
- `MemoryService`: runs, steps, articles, decisions, duplicates
- `TopicBacklogStore`, `SchedulerStore`, `SettingsStore`, `SecretStore`, `EmbeddingStore`
- `runStorageMigrations`, `LATEST_SCHEMA_VERSION`

## Dependencies

- Workspace: `@openblog/types`
- External: `better-sqlite3`

Schema: [Memory and persistence](../../docs/memory.md).

Overview of every workspace: [Packages](../../docs/packages.md).
