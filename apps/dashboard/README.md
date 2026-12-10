# @openblog/dashboard

The web dashboard (ADR-051): plain TypeScript compiled to ES modules plus static files, served by the server at `/`. It reaches the system only through the HTTP API with the API key.

## Public API

- `src/api.ts`: the typed API client
- `src/main.ts`: hash routing and the shell
- `src/views/`: runs, run detail, new run, topics, settings, first-run setup
- `src/markdown.ts`: the escaping Markdown renderer for article previews
- `static/`: `index.html` and `styles.css` (light and dark)

## Dependencies

- Workspace: none
- External: none

No runtime dependency; `npm run build` runs `tsc` and copies `static/` to `dist/`. Smoke test: `npm run test:browser`. Guide: [Operations](../../docs/operations.md#dashboard).

Overview of every workspace: [Packages](../../docs/packages.md).
