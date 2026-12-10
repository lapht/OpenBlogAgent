# @openblog/graph

The article workflow (LangGraph) and the ports it depends on (ADR-010, ADR-013).

## Public API

- `createArticleGenerationWorkflow(options)`: `run`, `begin`, `resume`, `approve`, `reject`, `revise`
- `ports.ts`: `LlmPort`, `PublishPort`, `TaxonomyPort`, `MemoryPort`, `SourceReaderPort`, `SemanticIndexPort`, `NotifierPort`
- Usage tracking and run budgets (`usage.ts`)

## Dependencies

- Workspace: `@openblog/agents`, `@openblog/logger`, `@openblog/providers`, `@openblog/notify`, `@openblog/publishers`, `@openblog/research`, `@openblog/types`
- External: `@langchain/langgraph`, `zod`

Depends on ports only, never on adapters. See [Concepts](../../docs/concepts.md#the-pipeline).

Overview of every workspace: [Packages](../../docs/packages.md).
