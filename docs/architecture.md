# Architecture

![Architecture](img/architecture.svg)

OpenBlogAgent is a TypeScript npm-workspaces monorepo: thin entry points in `apps/`, everything else in `packages/` (see [Packages](packages.md)). Dependencies point inwards: adapters implement ports that the workflow defines, and nothing in the workflow knows which provider, publisher or database it talks to (ADR-010).

## Layers

- **Entry points** (`apps/`). The CLI (`apps/cli`) parses arguments and prints results; the Fastify server (`apps/server`) adds the authenticated HTTP API, a bounded in-process run queue and serves the dashboard (`apps/dashboard`, plain TypeScript and static files that use only the API). Both call the composition root and contain no business logic (ADR-011, ADR-028, ADR-051).
- **Composition root** (`packages/app`). `createApplication(config, overrides?)` opens the SQLite store, resolves settings (environment, then the active stored version, then defaults; ADR-048) and builds one **runtime** per settings version in use: providers, publishers, taxonomy, the workflow, research, the scheduler, the semantic index, the connection tester. New runs use the active version; `resume`, `revise`, `approve` and `reject` use the version their run started with. Wiring is explicit constructor and factory injection, with no DI container (ADR-009).
- **Workflow** (`packages/graph`). The LangGraph `StateGraph` of `article-generation-workflow` ([diagram](img/workflow.svg)), its typed state (a step that has not run is `undefined`; each node validates its output with the agent's Zod schema; ADR-013), the quality loop, budgets, the duplicate policy and the ports it depends on: `LlmPort`, `PublishPort`, `TaxonomyPort`, `MemoryPort`, `SourceReaderPort`, `SemanticIndexPort`, `NotifierPort`.
- **Agents** (`packages/agents`). One folder per agent (planner, writer, editor, SEO, classification, review, research) with its prompt; every JSON reply goes through one validated, re-prompting helper (`generateStructured`; ADR-008). The deterministic quality rules live here too.
- **Adapters.** `providers` (OpenRouter, OpenAI-compatible, Ollama: timeouts, retries, error classification, fallback order, embeddings), `publishers` (Markdown, WordPress, Ghost, taxonomy providers), `storage` (SQLite with versioned migrations), `research` (the SSRF-safe fetcher, feeds and sitemaps, scoring), `images` (stock photo search and image generation for covers), `notify` (webhooks).

## A run, end to end

1. The CLI or `POST /runs` validates the brief (`@openblog/types`) and calls `workflow.begin`, which stores the run with its brief and settings version.
2. The workflow runs node by node. The `step()` wrapper records every execution in `workflow_steps` (output or error, attempt, model, tokens, cost, prompt hash) and adds `workflowId`, `step` and `attempt` to every log line (ADR-024).
3. The outcome (`awaiting_approval`, `published`, `needs_review`, `duplicate`, `failed`) is stored, a notification is sent if configured, and the CLI maps it to an exit code.
4. `resume` replays the stored step outputs into the state and runs only what is missing; `approve` publishes the stored article (ADR-015, ADR-021).

## Storage

One SQLite file (`OPENBLOG_MEMORY_DB_PATH`) holds runs, steps, articles, decisions, the topic backlog, scheduler locks and outcomes, settings versions, encrypted secrets and embeddings. Migrations are numbered and transactional (`PRAGMA user_version`); see [Memory and persistence](memory.md).

## Design choices worth knowing

- **Local-first server**: loopback, API key in a header, `Host` allowlist, strict CSP (ADR-047). See [Security](security.md).
- **Drafts first**: nothing goes live without approval by default (ADR-021).
- **No vector database**: embeddings are BLOBs in SQLite compared in code (ADR-054).
- **No frontend framework**: the dashboard is ~50 KB of compiled TypeScript with no runtime dependency (ADR-051).
- **One version** for the whole monorepo; the image and the GitHub Release are the deliverables (ADR-046).

Every decision with its context and consequences is in [Decisions](DECISIONS.md).
