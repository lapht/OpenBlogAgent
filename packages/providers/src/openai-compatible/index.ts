import { requestJson, type RequestPolicy } from "../http";
import {
  ProviderError,
  type EmbeddingProvider,
  type EmbedRequest,
  type EmbedResult,
  type GenerateRequest,
  type GenerateResult,
  type TextGenerationProvider
} from "../types";

export interface OpenAICompatibleProviderConfig extends RequestPolicy {
  /** Base URL up to the version segment, e.g. `https://api.openai.com/v1` or `http://127.0.0.1:1234/v1`. */
  baseUrl: string;
  /** Sent as `Authorization: Bearer`; optional because local servers usually need none. */
  apiKey?: string;
  model?: string;
  /** Model of `embed`; unset: `model`. */
  embeddingModel?: string;
  /** Extra request headers (Azure's `api-key`, an organization id); their values are treated as secrets. */
  headers?: Record<string, string>;
}

interface ChatCompletionResponse {
  model?: string;
  choices?: Array<{ message?: { content?: string | null } }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cost?: number;
  };
}

interface EmbeddingsResponse {
  model?: string;
  data?: Array<{ embedding?: number[]; index?: number }>;
  usage?: { prompt_tokens?: number; total_tokens?: number };
}

/**
 * Any endpoint that speaks the OpenAI Chat Completions API: OpenAI, Azure OpenAI, LM Studio,
 * vLLM, llama.cpp server, Groq and others (ADR-050). Same timeouts, retries and error
 * classification as OpenRouter; the cost is reported only when the endpoint includes one.
 */
export class OpenAICompatibleProvider implements TextGenerationProvider, EmbeddingProvider {
  public readonly id = "openai-compatible";

  constructor(public readonly config: OpenAICompatibleProviderConfig) {}

  async generate(request: GenerateRequest): Promise<GenerateResult> {
    const model = request.model ?? this.config.model;
    if (!model) {
      throw this.configError(
        "OPENAI_COMPATIBLE_MODEL is required for the openai-compatible provider"
      );
    }
    const messages = [
      ...(request.system ? [{ content: request.system, role: "system" }] : []),
      { content: request.prompt, role: "user" }
    ];

    const data = (await this.post(
      "/chat/completions",
      {
        messages,
        model,
        ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {})
      },
      request.signal
    )) as ChatCompletionResponse | null;

    const text = data?.choices?.[0]?.message?.content?.trim();
    if (!text) {
      throw new ProviderError({
        kind: "invalid_response",
        message: "openai-compatible endpoint returned an empty response",
        provider: this.id,
        retryable: false
      });
    }

    return {
      text,
      model: data?.model ?? model,
      usage: data?.usage
        ? {
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
            totalTokens: data.usage.total_tokens,
            cost: typeof data.usage.cost === "number" ? data.usage.cost : undefined
          }
        : undefined
    };
  }

  async embed(request: EmbedRequest): Promise<EmbedResult> {
    const model = request.model ?? this.config.embeddingModel ?? this.config.model;
    if (!model) {
      throw this.configError(
        "OPENAI_COMPATIBLE_EMBEDDING_MODEL (or OPENAI_COMPATIBLE_MODEL) is required for embeddings"
      );
    }
    const data = (await this.post(
      "/embeddings",
      { input: request.input, model },
      request.signal
    )) as EmbeddingsResponse | null;

    const items = data?.data ?? [];
    const vectors = [...items]
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map((item) => item.embedding);
    if (
      vectors.length !== request.input.length ||
      vectors.some((vector) => !Array.isArray(vector))
    ) {
      throw new ProviderError({
        kind: "invalid_response",
        message: `openai-compatible endpoint returned ${vectors.length} embedding(s) for ${request.input.length} input(s)`,
        provider: this.id,
        retryable: false
      });
    }

    return {
      vectors: vectors as number[][],
      model: data?.model ?? model,
      usage: data?.usage
        ? { promptTokens: data.usage.prompt_tokens, totalTokens: data.usage.total_tokens }
        : undefined
    };
  }

  private async post(path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
    const { apiKey, headers = {} } = this.config;
    return requestJson({
      ...this.config,
      provider: this.id,
      url: `${this.config.baseUrl.replace(/\/+$/, "")}${path}`,
      signal,
      secrets: [apiKey, ...Object.values(headers)],
      init: {
        body: JSON.stringify(body),
        headers: {
          ...headers,
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
          "Content-Type": "application/json"
        },
        method: "POST"
      }
    });
  }

  private configError(message: string): ProviderError {
    return new ProviderError({ kind: "auth", message, provider: this.id, retryable: false });
  }
}
