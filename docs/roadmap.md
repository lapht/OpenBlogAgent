# Roadmap

Legend: `[x]` done, `[~]` partial, `[ ]` planned. Work items live in the [GitHub issues and milestones](https://github.com/lapht/OpenBlogAgent/issues); [Current state](CURRENT_STATE.md) says what is verified and [Changelog](../CHANGELOG.md) what shipped in each release.

## Vision

A self-hosted, open and extensible pipeline that turns topics into reviewed, published blog articles, with a person in control of what goes live.

## Done

- [x] Foundation: TypeScript npm-workspaces monorepo, validated configuration, structured logging, CI, Docker (0.1.0)
- [x] MVP pipeline: planner, writer, editor, SEO, classification; quality gate with bounded regeneration; duplicate policy; drafts first with explicit approval; resume from stored steps; CLI with stable exit codes (0.2.0)
- [x] Publishers: Markdown, WordPress (REST, application passwords, taxonomy), Ghost (Admin API)
- [x] Providers: OpenRouter, Ollama, any OpenAI-compatible endpoint, configurable fallback order, per-step models, run budgets
- [x] Content: article brief, grounded generation from source pages, internal links, keyword rules, editorial review, prompt overrides
- [x] Research: SSRF-safe fetcher, feeds and sitemaps, scored topic backlog, enrichment, scheduler with limits and a time window, webhook notifications
- [x] Operations: authenticated local-first HTTP API, runtime settings in versions, encrypted credentials, release automation with a multi-arch image on GHCR
- [x] Dashboard: runs and review, topic backlog and scheduler status, configuration with connection tests (0.3.0)
- [x] Semantic duplicate detection with embeddings (0.3.0)
- [x] Documentation reorganized by reader journey and a project site (0.8.0)
- [x] Self-contained image: built-in scheduler, local embeddings, first access with a setup code, setup wizard and status page (0.8.0)
- [x] Autopilot: topics, writing, fact-checking and publishing with no human in the loop, with a monthly budget and self-protection (0.8.0)
- [x] Editorial profile, automatic topic sources without keys, topic selection with editorial judgment (0.8.0)
- [x] Article types, transparent fact-checking, semantic internal links, free cover images (0.8.0)
- [x] Publishing calendar with a buffer of ready articles, built-in statistics that steer topic choice (0.8.0)

## Next

- [~] Validation against real WordPress and Ghost sites (live smoke tests exist; they run only when credentials are provided)
- [ ] Metrics and tracing beyond run-correlated logs
- [ ] More publishing targets and research source types (see [Extending](extending.md))
- [ ] Multi-user access in front of the local-first server
