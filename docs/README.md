# OpenBlogAgent documentation

Start with [Getting started](getting-started.md), then read the page that matches what you are doing. The [project site](https://lapht.github.io/OpenBlogAgent/) has the overview.

## Use it

| Page                                  | What it covers                                                                                                                     |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| [Getting started](getting-started.md) | Install with Docker Compose (published image) or from source, the first article, the first run on the dashboard, the API key       |
| [Concepts](concepts.md)               | The pipeline, run outcomes, publication policy, quality gate, duplicates, budgets, research backlog and scheduler, links, sources  |
| [Configuration](configuration.md)     | Bootstrap, runtime and stored settings and their precedence, credentials, every variable                                           |
| [Operations](operations.md)           | CLI reference and exit codes, HTTP API, dashboard, scheduling, notifications, logs, backups, Docker install and upgrade, releasing |
| [Publishing](publishing.md)           | Markdown, WordPress and Ghost targets, drafts first and approval                                                                   |
| [Security](security.md)               | The local-first threat model, exposing the server on purpose, how secrets are handled                                              |

## Build on it

| Page                                | What it covers                                                                             |
| ----------------------------------- | ------------------------------------------------------------------------------------------ |
| [Architecture](architecture.md)     | How the apps, the composition root, the workflow, ports and adapters fit together          |
| [Packages](packages.md)             | Every workspace and its responsibility; each one also has its own `README.md`              |
| [Extending](extending.md)           | Adding a provider, a publisher or a research source                                        |
| [Memory and persistence](memory.md) | The SQLite schema, migrations and what each table holds                                    |
| [Development](development.md)       | Local setup, checks, the test suites (unit, integration, e2e, browser, live), contributing |

## Project

| Page                                 | What it covers                                              |
| ------------------------------------ | ----------------------------------------------------------- |
| [Current state](CURRENT_STATE.md)    | What is implemented and verified, and the known limitations |
| [Decisions](DECISIONS.md)            | Architecture decision records, with an index                |
| [Roadmap](roadmap.md)                | Phases and what is next                                     |
| [Changelog](../CHANGELOG.md)         | Changes per release                                         |
| [Internal notes](internal/README.md) | The original brief and planning documents, kept for history |

Images and diagrams are in [`img/`](img/): the dashboard screenshots are regenerated with `npm run docs:screenshots` (after `npm run build`), the diagrams are hand-written SVG.
