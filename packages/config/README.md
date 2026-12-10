# @openblog/config

Environment loading and validation (dotenv and Zod; ADR-001), and the settings model (ADR-048).

## Public API

- `envSchema`, `loadEnv`: every `OPENBLOG_*`, provider and publisher variable
- `settings.ts`: bootstrap, credential and runtime keys, `resolveSettings` (environment, stored, default)
- `catalog.ts`: `settingsCatalog()` for the dashboard (group, type, options, default, description)

## Dependencies

- Workspace: `@openblog/types`
- External: `dotenv`, `zod`

Every variable is documented in [Configuration](../../docs/configuration.md); `npm run check:docs` enforces it.

Overview of every workspace: [Packages](../../docs/packages.md).
