import { logger } from "@openblog/logger";

import {
  ProviderError,
  type GenerateRequest,
  type GenerateResult,
  type TextGenerationProvider
} from "./types";

/**
 * Tries the providers in order (ADR-050). The next one is used only when the current one fails
 * with a retryable error (unavailable, rate limited, timed out): auth, configuration and response
 * errors would fail the same way elsewhere, or hide a bug. The per-call model goes to the first
 * provider only, because a model id of one service means nothing to the next.
 */
export function createProviderChain(providers: TextGenerationProvider[]): TextGenerationProvider {
  const [first, ...rest] = providers;
  if (!first) {
    throw new Error("At least one text generation provider must be configured");
  }
  if (rest.length === 0) {
    return first;
  }

  return {
    id: providers.map((provider) => provider.id).join("+"),
    async generate(request: GenerateRequest): Promise<GenerateResult> {
      const failures: Array<{ id: string; message: string }> = [];
      let firstError: ProviderError | undefined;

      for (const [index, provider] of providers.entries()) {
        try {
          const result = await provider.generate(
            index === 0 ? request : { ...request, model: undefined }
          );
          logger.info("Text generation provider answered", { provider: provider.id });
          return result;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (index === 0) {
            if (!(error instanceof ProviderError) || !error.retryable) {
              throw error;
            }
            firstError = error;
          }
          failures.push({ id: provider.id, message });
          const next = providers[index + 1];
          const retryable = error instanceof ProviderError && error.retryable;
          if (next && retryable) {
            logger.warn("Provider unavailable, falling back", {
              provider: provider.id,
              fallback: next.id,
              kind: (error as ProviderError).kind
            });
            continue;
          }
          break;
        }
      }

      throw new ProviderError({
        kind: firstError!.kind,
        message: `No LLM provider available. ${failures
          .map((failure) => `${failure.id} failed: ${failure.message}.`)
          .join(" ")}`,
        provider: first.id,
        retryable: false,
        status: firstError!.status
      });
    }
  };
}

export interface DefaultProviderOptions {
  /** Preferred provider. When omitted, `ollama` is used directly. */
  openRouter?: TextGenerationProvider;
  /** Secondary provider, used when the primary is unavailable (retryable failures only). */
  ollama?: TextGenerationProvider;
}

/** The historical OpenRouter → Ollama chain; kept for callers that build the two directly. */
export function createDefaultTextGenerationProvider(
  options: DefaultProviderOptions
): TextGenerationProvider {
  return createProviderChain(
    [options.openRouter, options.ollama].filter(
      (provider): provider is TextGenerationProvider => provider !== undefined
    )
  );
}

export * from "./types";
export * from "./openrouter";
export * from "./ollama";
export * from "./openai-compatible";
export * from "./local";
