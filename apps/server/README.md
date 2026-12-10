# @openblog/server

The Fastify HTTP server: the authenticated run, topic, schedule and settings API, the bounded in-process run queue, the OpenAPI document and the dashboard's static files.

## Public API

- `src/app.ts`: `buildServer(options)` (routes are registered only when given an `application`)
- `src/main.ts`: loads the configuration, resolves the API key, builds the application and listens
- `src/routes/`: `runs` (and topic generation), `topics`, `settings`, `secrets`, `health`, `version`
- `src/plugins/`: `auth` (API key), `local-first` (`Host` allowlist, security headers), `cors`, `error-handler`, `dashboard`

## Dependencies

- Workspace: `@openblog/app`, `@openblog/config`, `@openblog/dashboard`, `@openblog/graph`, `@openblog/logger`, `@openblog/shared`, `@openblog/types`
- External: `@fastify/cors`, `@fastify/swagger`, `fastify`, `zod`

Run it with `npm run dev` or `node apps/server/dist/main.js`. Reference: [Operations](../../docs/operations.md#http-api), [Security](../../docs/security.md).

Overview of every workspace: [Packages](../../docs/packages.md).
