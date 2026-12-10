# Extending

There is no plugin SDK or runtime loading: extensions are code in this repository, wired explicitly in the composition root (`packages/app/src/index.ts`; ADR-009, ADR-011). The contracts below are small on purpose. Each addition needs tests (see [Development](development.md)) and, when it adds settings, the schema, `docs/configuration.md`, `.env.example` and the settings catalog (`npm run check:docs` and the type check enforce them).

## A text-generation provider

Implement `TextGenerationProvider` from `@openblog/providers` (`packages/providers/src/types.ts`):

```ts
interface TextGenerationProvider {
  readonly id: string;
  generate(request: GenerateRequest): Promise<GenerateResult>; // text, model, usage
}
```

Use `requestJson` (`packages/providers/src/http.ts`) for timeouts, retries with backoff and error classification, and throw `ProviderError` with the right `kind` and `retryable`: the chain falls back to the next provider only on retryable errors (ADR-050). Then add its id to `PROVIDER_IDS` in the config schema and build it in `createTextProviders`. A provider that can embed also implements `EmbeddingProvider` (`embed({ input })` returns one vector per input) and can be offered in `OPENBLOG_EMBEDDINGS_PROVIDER` (`createEmbeddingProvider` in `packages/app/src/semantic.ts`).

## A publisher

Implement `IPublisher` from `@openblog/publishers` (`packages/publishers/src/types.ts`):

```ts
interface IPublisher {
  id: string;
  name: string;
  validate(article: PublishArticle): Promise<PublisherValidationResult>;
  supports(article: PublishArticle): boolean;
  publish(article: PublishArticle): Promise<PublishResult>; // success only when the target confirmed
  findExisting?(article: { slug: string }): Promise<ExistingPost | null>; // duplicate check
  checkConnection?(): Promise<{ detail: string }>; // dashboard test: create and change nothing
}
```

Respect `article.status` (draft until approval), be idempotent by slug (a resumed or revised run updates its own draft instead of creating a second one), and report failures as `PublishResult` errors with a stable `code` rather than throwing. Register it in `createPublishersFromConfig` (`packages/publishers/src/factory.ts`) and add its id to `OPENBLOG_DEFAULT_PUBLISHER`. The Markdown, WordPress and Ghost publishers are complete examples; [Publishing](publishing.md) documents their behavior.

## A research source type

Feeds (RSS 2.0, RSS 1.0, Atom) and XML sitemaps are parsed in `packages/research/src/topics/`. A new type adds a `type` to the sources schema (`config.ts`), a parser that turns the fetched body into `TopicCandidate`s, and a branch in `collect.ts`. Always fetch through the given `ContentFetcher` (never `fetch` directly): it is what enforces the SSRF rules ([Security](security.md)).

## An agent or a prompt

Changing what an agent says does not need code: `OPENBLOG_PROMPTS_DIR` replaces the instructions of each agent while the output contracts stay in code ([Configuration](configuration.md#prompt-overrides)). A new agent goes in `packages/agents/src/<name>/` with its prompt, a Zod schema for its reply and `generateStructured`, and becomes a node of the workflow in `packages/graph` (add its state field to the `Annotation` and the node that produces it).
