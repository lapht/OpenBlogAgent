# @openblog/providers

Text-generation and embedding providers with timeouts, retries with backoff and error classification (ADR-050, ADR-054).

## Public API

- `OpenRouterProvider`, `OpenAICompatibleProvider`, `OllamaProvider`
- `LocalEmbeddingProvider`: the multilingual embeddings model shipped in the image, run on the CPU with ONNX Runtime (ADR-055)
- `createProviderChain`: falls back to the next provider only on retryable errors
- `TextGenerationProvider`, `EmbeddingProvider`, `ProviderError`

## Dependencies

- Workspace: `@openblog/logger`, `@openblog/types`
- External: `onnxruntime-node`, `@huggingface/tokenizers`

Uses the global `fetch`; no SDK dependency. Adding one: [Extending](../../docs/extending.md#a-text-generation-provider).

Overview of every workspace: [Packages](../../docs/packages.md).
