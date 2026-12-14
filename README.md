# OpenBlogAgent

**A blog that writes itself, from one Docker container.** A self-hosted AI blog agent with fact-checking, a quality gate and the providers you choose.

[![CI](https://github.com/lapht/OpenBlogAgent/actions/workflows/ci.yml/badge.svg)](https://github.com/lapht/OpenBlogAgent/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/lapht/OpenBlogAgent?sort=semver)](https://github.com/lapht/OpenBlogAgent/releases)
[![Image](https://img.shields.io/badge/image-ghcr.io%2Flapht%2Fopenblogagent-blue)](https://github.com/lapht/OpenBlogAgent/pkgs/container/openblogagent)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Site](https://img.shields.io/badge/site-lapht.github.io-blue.svg)](https://lapht.github.io/OpenBlogAgent/)

<p align="center"><img src="docs/img/dashboard-run.png" width="760" alt="The dashboard's run page: quality gate passed, title, slug, category, tags and the rendered article. Demo data."><br><sub>The run page of the dashboard. Demo data.</sub></p>

Tell OpenBlogAgent what your blog is about and it does the rest: it finds topics on those subjects, writes with the LLM you choose, checks every claim against its sources, adds internal links and a free cover, and publishes on your calendar, learning from the statistics what readers like. Out of the box articles go to your blog **as drafts** that you approve; the setup wizard lets you choose automatic publishing instead, for articles that passed every check. Everything is stored in one SQLite file, so any run can be inspected, resumed or approved later.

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
| Autopilot: topics from your subjects (editorial profile, Wikipedia, discovered feeds, gap analysis), judged choice with variety, self-healing | new                                                                  |
| Fact-check against source excerpts, visible to readers; article types; semantic internal links; free cover images with credit                 | new                                                                  |
| Publishing calendar with a buffer of ready articles; statistics (anonymous counter or Search Console) that steer topic choice                 | new                                                                  |
| Web dashboard: setup wizard, status, runs and review, topics, blog profile, calendar, performance, settings with connection tests             | stable                                                               |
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
