# @openblog/agents

The agents and their prompts: planner, writer, editor, SEO, classification, editorial review and the research (enrichment) agent, plus the deterministic quality rules.

## Public API

- `create*Agent` factories, one folder per agent with `agent.ts`
- `prompts/`: the built-in prompts and the override placeholders
- `structured-output.ts`: `generateStructured`, validated JSON replies with bounded re-prompting (ADR-008)
- `quality/`: `validateArticle` and the violation codes

## Dependencies

- Workspace: `@openblog/providers`, `@openblog/types`
- External: `zod`

Agents depend on an LLM port, never on a concrete provider.

Overview of every workspace: [Packages](../../docs/packages.md).
