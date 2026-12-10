# @openblog/research

Reading the outside world safely: the SSRF-safe content fetcher, RSS/Atom feeds and sitemaps, topic candidates and their scoring.

## Public API

- `createContentFetcher`, `ContentFetcher`, `FetchError`: DNS checked before connecting and after each redirect
- `createSourceReader`: extracts the main text of a brief's source pages
- `collectTopicCandidates`, `scoreCandidate`, the sources file schema (`loadResearchSources` in `@openblog/app` reads it)

## Dependencies

- Workspace: `@openblog/logger`, `@openblog/types`
- External: `fast-xml-parser`, `yaml`, `zod`

See [Security](../../docs/security.md) and [Operations](../../docs/operations.md#topic-backlog).

Overview of every workspace: [Packages](../../docs/packages.md).
