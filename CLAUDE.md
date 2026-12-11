# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

OpenBlogAgent is a TypeScript npm-workspaces monorepo (`apps/*`, `packages/*`, scope `@openblog/*`) that turns a topic into a reviewed blog article and publishes it. Read the docs instead of re-deriving them: [docs/README.md](docs/README.md) is the index, [docs/architecture.md](docs/architecture.md) the structure, [docs/packages.md](docs/packages.md) and each workspace's `README.md` the boundaries, [docs/DECISIONS.md](docs/DECISIONS.md) the reasons.

## Commands

Use npm (not pnpm). The full list is in [docs/development.md](docs/development.md).

```bash
npm ci
npm run build                  # all workspaces in dependency order
npm start -- generate "topic"  # the built CLI (apps/cli/dist); does not rebuild
npm run typecheck && npm run lint && npm run format && npm test
npm run check:docs             # settings documented, links, package READMEs, ADR index (--fix rewrites it)
npx vitest run tests/unit/seo-agent.test.ts -t "name"
```

Commits follow Conventional Commits (commitlint via husky; lint-staged runs prettier/eslint).

## Working rules

- **Build order matters.** Packages resolve each other through `main: dist/index.js`: after changing a package, `npm run build` (or `npm run build:packages`) before running the CLI, the server or tests that go through `createApplication`. Unit tests import `packages/*/src` directly.
- `packages/graph/src/workflows/article-generation-workflow.ts` is the center: a LangGraph `StateGraph` that depends on ports (`packages/graph/src/ports.ts`), never on adapters. Adding a state field means updating the `Annotation` and the node that produces it.
- `packages/app` is the only composition root; the CLI and the server only call `createApplication`.
- TypeScript is strict CommonJS with `noUnusedLocals`/`noUnusedParameters`: unused imports fail the build.
- A new setting needs the Zod schema, `docs/configuration.md`, `.env.example` and `catalog-data.ts` (group and description); a decision someone could question needs an ADR at the bottom of `docs/DECISIONS.md`; user-visible changes go in `CHANGELOG.md` under `Unreleased`.
- Errors crossing the server boundary are recognized by `error.name`, not `instanceof` (tests load the app from `src`, the server from `dist`).
- `OPENBLOG_PUBLICATION_POLICY` defaults to `draft`: never make a run publish live by default.

## Notes

- `.env` is present locally and holds real credentials. Don't print or commit it. Use `.env.example` for documentation.

## Local environment

- Local Node is v22 (npm 10) managed by `fnm` (default alias 22, initialised in `~/.zshrc`), matching CI (Node 22/24) and the image (Node 22). In a non-interactive shell run `eval "$(fnm env --shell bash)"; fnm use 22` first, otherwise `/usr/local/bin/node` (v18, too old for Fastify's `diagnostics_channel.tracingChannel`) is picked up.
- npm requests to the registry can stall for ~85s per batch because of broken IPv6 routing, and `npm ci` can fail with `ETIMEDOUT` on an IPv6 address. Prefix npm commands with `NODE_OPTIONS=--dns-result-order=ipv4first` (e.g. `NODE_OPTIONS=--dns-result-order=ipv4first npm ci`), which makes installs take seconds.
- Don't run `npx npm@10 ci --dry-run` here: it wiped `node_modules`. If `node_modules` is empty or `tsc: command not found`, run `npm ci`.

## Issue Workflow

When asked to implement a GitHub issue (`gh issue view <n>`), do the whole flow without asking for further confirmation, as long as there are no errors:

1. Create a branch from `main` (e.g. `ci/short-description`, `feat/...`, `fix/...`).
2. Implement, then run the relevant checks (`npm run build`, `typecheck`, `lint`, `format`, `test`).
3. Commit with a Conventional Commits message that references the issue (`Closes #<n>`).
4. Push and open the PR with `gh pr create --base main`, with `Closes #<n>` in the body.

5. Cleanup, once the PR is open and pushed: switch back to `main`, then delete the local issue branch (`git branch -d <branch>`) and remove any worktree created for it (`git worktree remove <path>`, then `git worktree prune`). Don't delete the remote branch (the PR needs it). If the branch has unpushed or unmerged work, don't force-delete it, and report that instead.

If a step fails (checks, push, PR creation), stop and report the error instead of proceeding. Never commit `.env`.

`npm ci` in CI fails if `package-lock.json` is out of sync with any workspace `package.json`. When you add or change a dependency, regenerate the lockfile (`npm install --package-lock-only --ignore-scripts`) and commit it.
