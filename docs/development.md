# Development

How to work on OpenBlogAgent itself. Contribution rules (branches, commit convention, required checks) are in [CONTRIBUTING.md](../CONTRIBUTING.md); the design is in [Architecture](architecture.md) and [Decisions](DECISIONS.md).

## Setup

Node 20 or 22 with npm (not pnpm). From a clone:

```bash
npm ci
npm run build     # every workspace in dependency order; packages resolve each other through dist/
npm test
npm run dev       # the server with the dashboard on http://127.0.0.1:3000
```

Packages depend on each other through workspace links and `main: dist/index.js`, so after changing a package run `npm run build` (or `npm run build:packages`) before the CLI or the server sees it. Tests import `packages/*/src` directly, except the ones that go through the composition root (they resolve `@openblog/*` through `dist`): build before `npm test`.

## Checks

| Command                 | What it checks                                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `npm run typecheck`     | `tsc --noEmit` per workspace (strict, `noUnusedLocals`)                                                            |
| `npm run lint`          | ESLint                                                                                                             |
| `npm run format`        | Prettier (`format:write` fixes)                                                                                    |
| `npm test`              | Vitest, offline: no network or keys                                                                                |
| `npm run check:docs`    | Every setting documented and in `.env.example`, links in README, docs, package READMEs and the site, the ADR index |
| `npm run check:deps`    | Every imported package is declared by the workspace that imports it                                                |
| `npm run check:version` | All workspaces share one version                                                                                   |

CI (`.github/workflows/ci.yml`) runs all of them on Node 20 and 22, the browser smoke test, and builds and starts the Docker image.

## Tests

`tests/` is split by scope; all suites use fakes for providers and remote services unless stated:

- `tests/unit`: one module at a time (agents, quality rules, providers with a stubbed `fetch`, publishers against fake servers, storage on temporary SQLite files, research parsing and scoring, the CLI parser).
- `tests/integration`: the Fastify server with the real application (API, authentication, local-first rules, settings, credentials).
- `tests/e2e`: the whole workflow with scripted providers (routing per agent, prompt overrides, review, resume).
- `tests/browser`: the dashboard in Chromium (below).
- `tests/live`: real services, opt-in (below).
- `tests/mocks` and `tests/fixtures`: scripted and routed providers, a deterministic embeddings provider, lenient quality settings, feeds and sitemaps.

Single file or test: `npx vitest run tests/unit/seo-agent.test.ts`, `npx vitest run tests/unit/publishing.test.ts -t "name"`. `npm run test:coverage` reports coverage.

### Browser smoke tests

`npm run test:browser` runs `tests/browser/*.browser.ts`: the dashboard in headless Chromium against a real server with a fake provider (start a run, revise it from `needs_review`, approve it). It needs `npm run build` first and a browser for `playwright-core`: `npx playwright-core install --only-shell chromium` (CI does both). With `OPENBLOG_SCREENSHOTS_DIR=<dir>` it saves screenshots of the views in light and dark.

## Live smoke tests

`npm run test:live` runs `tests/live/*.live.ts` against real services with `vitest.live.config.ts`. It is not part of `npm test` or coverage, and with no variable set every suite is skipped and the command exits 0. It only reads `OPENBLOG_LIVE_*` variables (not `.env` or the regular `OPENROUTER_*` ones), so real credentials are never used by accident; use a test site.

| Suite      | Runs when set                                                                                                                      | Cost and cleanup                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| OpenRouter | `OPENBLOG_LIVE_OPENROUTER_API_KEY` (optional `OPENBLOG_LIVE_OPENROUTER_MODEL`, `OPENBLOG_LIVE_MAX_COST_PER_RUN`, default 0.01 USD) | One 16-token call; fails if the reported cost exceeds the ceiling                                            |
| Ollama     | `OPENBLOG_LIVE_OLLAMA_BASE_URL` and a reachable server (optional `OPENBLOG_LIVE_OLLAMA_MODEL`)                                     | Local, free; skipped when the server does not answer                                                         |
| WordPress  | `OPENBLOG_LIVE_WORDPRESS_ENDPOINT`, `OPENBLOG_LIVE_WORDPRESS_USERNAME`, `OPENBLOG_LIVE_WORDPRESS_APPLICATION_PASSWORD`             | Publishes a **draft**, finds it, updates it, then deletes it (by id and by slug); no terms are created       |
| Ghost      | `OPENBLOG_LIVE_GHOST_ENDPOINT`, `OPENBLOG_LIVE_GHOST_ADMIN_API_KEY`                                                                | Publishes a **draft**, finds it, updates it, then deletes it by slug; may leave the tag `openblog-live-test` |

Posts use a `openblog-live-test-<time>` slug and are always drafts. The "Live smoke tests" GitHub Actions workflow (`workflow_dispatch` only, never on pull requests) runs the same command with repository secrets named like the variables above (the optional model, ceiling and Ollama model are repository variables).

## Documentation

Docs live in `docs/` ([index](README.md)); each workspace has a `README.md`. When you add a setting, a command or an endpoint, document it where the reader looks for it (`configuration.md`, `operations.md`) and add an ADR for a decision that someone could reasonably question. `npm run check:docs` keeps settings, links and the ADR index honest (`node scripts/check-docs.mjs --fix` rewrites the index).

The dashboard screenshots in `docs/img/` and the site's social preview come from a demo database: `npm run build && npm run docs:screenshots` (needs the Chromium of `playwright-core`). The diagrams are hand-written SVG in `docs/img/`. The project site is `site/index.html`, published by `.github/workflows/pages.yml`.
