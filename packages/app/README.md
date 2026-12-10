# @openblog/app

The composition root (ADR-011): builds everything from validated configuration and hands the CLI and the server one `Application`.

## Public API

- `createApplication(config, overrides?)`: store, settings, one runtime per settings version, workflow facade
- `createTextProviders`, `createEmbeddingProvider`, `createSemanticIndex`
- `createResearchService`, `createSchedulerService`, `createSettingsService`, `createConnectionTester`
- API key helpers (`resolveApiKey`, `rotateApiKey`) and secrets helpers

## Dependencies

- Workspace: `@openblog/agents`, `@openblog/config`, `@openblog/graph`, `@openblog/logger`, `@openblog/notify`, `@openblog/providers`, `@openblog/publishers`, `@openblog/research`, `@openblog/storage`, `@openblog/types`
- External: `zod`

See [Architecture](../../docs/architecture.md).

Overview of every workspace: [Packages](../../docs/packages.md).
