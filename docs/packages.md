# Packages

npm workspaces under the `@openblog/*` scope, all private and released together under one version (ADR-046). Each one has a `README.md` with its public API and dependencies. Dependencies point inwards: apps use `@openblog/app`, the workflow uses ports, adapters implement them ([Architecture](architecture.md)).

## Apps

| Workspace                                       | Responsibility                                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [`apps/cli`](../apps/cli/README.md)             | The `openblog` command line; the Docker image's default entry point                         |
| [`apps/server`](../apps/server/README.md)       | Fastify HTTP API (API key, local-first rules, run queue, OpenAPI) and the dashboard's files |
| [`apps/dashboard`](../apps/dashboard/README.md) | The web dashboard: plain TypeScript and static files that use only the HTTP API             |

## Core

| Workspace                                          | Responsibility                                                                                                      |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| [`@openblog/app`](../packages/app/README.md)       | Composition root: `createApplication`, runtimes per settings version, research, scheduler, settings, semantic index |
| [`@openblog/graph`](../packages/graph/README.md)   | The LangGraph article workflow and its ports                                                                        |
| [`@openblog/agents`](../packages/agents/README.md) | Planner, writer, editor, SEO, classification, review and research agents; structured output; quality rules          |
| [`@openblog/config`](../packages/config/README.md) | Environment schema and loading, settings kinds and precedence, the settings catalog                                 |
| [`@openblog/types`](../packages/types/README.md)   | Shared types and the article brief schema                                                                           |

## Adapters

| Workspace                                                  | Responsibility                                                                                                         |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| [`@openblog/providers`](../packages/providers/README.md)   | OpenRouter, OpenAI-compatible and Ollama: generation, embeddings, retries, fallback order                              |
| [`@openblog/publishers`](../packages/publishers/README.md) | Markdown, WordPress and Ghost publishers, the publisher manager, taxonomy providers                                    |
| [`@openblog/storage`](../packages/storage/README.md)       | SQLite: migrations, runs and steps, backlog, scheduler, settings, encrypted secrets, embeddings                        |
| [`@openblog/research`](../packages/research/README.md)     | SSRF-safe fetcher, source page reader, feeds and sitemaps, candidate scoring                                           |
| [`@openblog/images`](../packages/images/README.md)         | Cover images: Openverse, Pexels, Unsplash, Cloudflare Workers AI and OpenAI-compatible image APIs, licenses, relevance |
| [`@openblog/notify`](../packages/notify/README.md)         | Webhook notifications (generic, Slack, Discord)                                                                        |

## Support

| Workspace                                          | Responsibility                              |
| -------------------------------------------------- | ------------------------------------------- |
| [`@openblog/logger`](../packages/logger/README.md) | Pino logger, redaction, per-run log context |
| [`@openblog/shared`](../packages/shared/README.md) | Version and constants shared by the apps    |

`npm run check:deps` checks that every imported package is declared by the workspace that imports it; `npm run check:docs` checks that every workspace has a README.
