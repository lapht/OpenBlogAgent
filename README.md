# OpenBlogAgent

**From a topic to a reviewed blog draft, on your own machine.** A self-hosted AI writing pipeline with a quality gate, human approval and the providers you choose.

[![CI](https://github.com/lapht/OpenBlogAgent/actions/workflows/ci.yml/badge.svg)](https://github.com/lapht/OpenBlogAgent/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/lapht/OpenBlogAgent?sort=semver)](https://github.com/lapht/OpenBlogAgent/releases)
[![Image](https://img.shields.io/badge/image-ghcr.io%2Flapht%2Fopenblogagent-blue)](https://github.com/lapht/OpenBlogAgent/pkgs/container/openblogagent)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Site](https://img.shields.io/badge/site-lapht.github.io-blue.svg)](https://lapht.github.io/OpenBlogAgent/)

<p align="center"><img src="docs/img/dashboard-run.png" width="760" alt="The dashboard's run page: quality gate passed, title, slug, category, tags and the rendered article. Demo data."><br><sub>The run page of the dashboard. Demo data.</sub></p>

OpenBlogAgent plans, writes, edits and optimizes an article with an LLM, checks it against deterministic quality rules, and sends it to your blog **as a draft** that you approve. It can find topics in your feeds and sitemaps, run on a schedule within daily limits, and tell you when something needs a person. Everything is stored in one SQLite file, so any run can be inspected, resumed or approved later.

## Features

|                                                                                                                                               | Status                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Pipeline: planner → writer → editor → SEO → quality gate → review → classification → publisher                                                | stable                                                               |
| Drafts first, explicit approval, revise with feedback, reject; resume a failed run from its last step                                         | stable                                                               |
| Providers: OpenRouter, any OpenAI-compatible API (OpenAI, Azure, Groq, LM Studio, vLLM), Ollama; fallback order, per-step models, run budgets | stable                                                               |
| Publishers: Markdown files, WordPress (REST), Ghost (Admin API)                                                                               | stable (WordPress and Ghost tested against fakes; live tests opt-in) |
| Duplicate policy: topic, slug, title, remote post; semantic with embeddings (opt-in)                                                          | stable                                                               |
| Article brief, grounded generation from source pages, internal links, keyword rules, prompt overrides                                         | stable                                                               |
| Topic backlog from RSS/Atom feeds and sitemaps, scoring, enrichment; scheduler with limits; webhooks                                          | stable                                                               |
| Web dashboard: runs and review, topics, settings with connection tests                                                                        | stable                                                               |
| Local-first HTTP API, runtime settings in versions, encrypted write-only credentials                                                          | stable                                                               |
| Multi-arch image on GHCR (`amd64`, `arm64`)                                                                                                   | stable                                                               |

## Quick start

One command, nothing else to install:

```bash
docker run -d --name openblog --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -v openblog-data:/app/data ghcr.io/lapht/openblogagent
```

Open <http://127.0.0.1:3000/>, enter the setup code printed in the container log (`docker logs openblog`), choose a password, and follow the five-step setup wizard: your subjects, the AI service, where to publish, the rhythm and the budget, then a test article and **Start the autopilot**. The image runs the server, the dashboard and the scheduler, and ships the embeddings model it needs. The CLI is in the same image (`docker exec openblog node apps/cli/dist/index.js list`). From source: `npm ci && npm run build`, then `npm start -- generate "Why caching matters" --dry-run`.

Full walkthrough: [Getting started](docs/getting-started.md).

## How it works

```text
topic + brief ─► duplicate check ─► planner ─► writer ─► editor ─► SEO ─► duplicate check ─► quality gate ─► review ─► classification ─► publisher
                                                  ▲                                               │ fails: regenerate (bounded)
                                                  └───────────────────────────────────────────────┘ then needs_review
```

By default the publisher sends a draft and the run waits for `approve`. Details: [Concepts](docs/concepts.md), [Architecture](docs/architecture.md).

## Documentation

[Docs index](docs/README.md) · [Getting started](docs/getting-started.md) · [Concepts](docs/concepts.md) · [Configuration](docs/configuration.md) · [Operations](docs/operations.md) · [Publishing](docs/publishing.md) · [Security](docs/security.md) · [Development](docs/development.md) · [Decisions](docs/DECISIONS.md) · [Changelog](CHANGELOG.md)

## Contributing

Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Security reports: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
