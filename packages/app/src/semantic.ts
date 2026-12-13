import { createHash } from "node:crypto";

import type { EnvSchema } from "@openblog/config";
import { semanticArticleText, type SemanticIndexPort, type SemanticMatch } from "@openblog/graph";
import type { ILogger } from "@openblog/logger";
import {
  DEFAULT_OLLAMA_EMBEDDING_MODEL,
  defaultLocalModelDir,
  LOCAL_EMBEDDING_MODEL,
  LocalEmbeddingProvider,
  localModelAvailable,
  OllamaProvider,
  OpenAICompatibleProvider,
  ProviderError,
  type EmbeddingProvider
} from "@openblog/providers";
import type { EmbeddingStore } from "@openblog/storage";

/** Texts sent in one embeddings call by the backfill and the topic scoring. */
const BATCH_SIZE = 16;
/** Vectors of recent texts kept in memory, so `findSimilar` then `remember` embed once. */
const CACHE_SIZE = 64;

/** Semantic duplicate detection over the stored embeddings (ADR-054). */
export interface SemanticIndex extends SemanticIndexPort {
  /** Provider and model the vectors are made with, e.g. `ollama:nomic-embed-text`. */
  readonly model: string;
  readonly threshold: number;
  /**
   * The closest stored article for each text, whatever the score (null when there is none). Topic
   * vectors are kept by `key`, so an unchanged text is not embedded again.
   */
  matchTopics(items: Array<{ key: string; text: string }>): Promise<Map<string, SemanticMatch>>;
  /** Embeds the stored articles that have no vector for the current model. */
  backfill(): Promise<{ model: string; embedded: number }>;
  /** Cosine similarity of every text with every reference (rows: texts). Nothing is stored. */
  similarities(texts: string[], references: string[]): Promise<number[][]>;
  relatedness: NonNullable<SemanticIndexPort["relatedness"]>;
}

export interface SemanticIndexOptions {
  provider: EmbeddingProvider;
  /** The model asked of the provider; the stored id is `provider.id:model`. */
  model: string;
  store: EmbeddingStore;
  threshold: number;
  logger?: ILogger;
}

const hashText = (text: string): string => createHash("sha256").update(text).digest("hex");

/** Cosine similarity; 0 for vectors of different dimension or zero length. */
export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index]!;
    const y = b[index]!;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  return normA === 0 || normB === 0 ? 0 : dot / Math.sqrt(normA * normB);
}

export function createSemanticIndex(options: SemanticIndexOptions): SemanticIndex {
  const { provider, store, threshold } = options;
  const modelId = `${provider.id}:${options.model}`;
  const cache = new Map<string, number[]>();

  const embed = async (texts: string[]): Promise<number[][]> => {
    // Kept here too: a long list can push its own first vectors out of the small cache.
    const found = new Map<string, number[]>();
    for (const text of texts) {
      const cached = cache.get(text);
      if (cached) found.set(text, cached);
    }
    const missing = [...new Set(texts.filter((text) => !found.has(text)))];
    for (let start = 0; start < missing.length; start += BATCH_SIZE) {
      const batch = missing.slice(start, start + BATCH_SIZE);
      const result = await provider.embed({ input: batch, model: options.model });
      batch.forEach((text, index) => {
        found.set(text, result.vectors[index]!);
        cache.delete(text);
        cache.set(text, result.vectors[index]!);
        if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
      });
    }
    return texts.map((text) => found.get(text)!);
  };

  const closest = (
    vector: number[],
    articles: ReturnType<EmbeddingStore["articleVectors"]>
  ): SemanticMatch | null => {
    let best: SemanticMatch | null = null;
    for (const article of articles) {
      const score = cosineSimilarity(vector, article.vector);
      if (!best || score > best.score) {
        best = { workflowId: article.workflowId, title: article.title, score };
      }
    }
    return best;
  };

  return {
    model: modelId,
    threshold,

    async findSimilar({ text, excludeWorkflowId }) {
      const articles = store.articleVectors(modelId, excludeWorkflowId);
      // Nothing to compare with: no call to the provider.
      if (articles.length === 0 || !text.trim()) return null;
      const [vector] = await embed([text]);
      const best = closest(vector!, articles);
      if (best && best.score >= threshold) {
        options.logger?.info("Semantic match found", { model: modelId, ...best, threshold });
        return best;
      }
      return null;
    },

    async remember({ workflowId, text }) {
      if (!text.trim()) return;
      const textHash = hashText(text);
      if (store.get("article", workflowId, modelId)?.textHash === textHash) return;
      const [vector] = await embed([text]);
      store.put({ kind: "article", refId: workflowId, model: modelId, vector: vector!, textHash });
    },

    async matchTopics(items) {
      const matches = new Map<string, SemanticMatch>();
      const articles = store.articleVectors(modelId);
      if (articles.length === 0 || items.length === 0) return matches;

      const vectors = new Map<string, ArrayLike<number>>();
      const toEmbed: Array<{ key: string; text: string; textHash: string }> = [];
      for (const item of items) {
        const textHash = hashText(item.text);
        const stored = store.get("topic", item.key, modelId);
        if (stored?.textHash === textHash) vectors.set(item.key, stored.vector);
        else toEmbed.push({ ...item, textHash });
      }
      const embedded = await embed(toEmbed.map((item) => item.text));
      toEmbed.forEach((item, index) => {
        const vector = embedded[index]!;
        store.put({
          kind: "topic",
          refId: item.key,
          model: modelId,
          vector,
          textHash: item.textHash
        });
        vectors.set(item.key, vector);
      });

      for (const [key, vector] of vectors) {
        const best = closest(Array.from(vector), articles);
        if (best) matches.set(key, best);
      }
      return matches;
    },

    async relatedness({ text, candidates }) {
      if (candidates.length === 0 || !text.trim()) return candidates.map(() => 0);
      // An article's stored vector is the one the duplicate check made, and stays its own (never
      // replaced here); a post's is stored on first use and reused while its text is unchanged.
      const vectors: Array<ArrayLike<number> | undefined> = [];
      const missing: Array<{
        index: number;
        kind: "article" | "post";
        key: string;
        text: string;
        textHash: string;
      }> = [];
      candidates.forEach((candidate, index) => {
        const textHash = hashText(candidate.text);
        const stored = store.get(candidate.kind, candidate.key, modelId);
        if (stored && (candidate.kind === "article" || stored.textHash === textHash)) {
          vectors[index] = stored.vector;
        } else if (candidate.text.trim()) missing.push({ index, ...candidate, textHash });
      });
      const embedded = await embed([text, ...missing.map((candidate) => candidate.text)]);
      missing.forEach((candidate, offset) => {
        const vector = embedded[offset + 1]!;
        store.put({
          kind: candidate.kind,
          refId: candidate.key,
          model: modelId,
          vector,
          textHash: candidate.textHash
        });
        vectors[candidate.index] = vector;
      });
      const query = embedded[0]!;
      return candidates.map((_, index) => {
        const vector = vectors[index];
        return vector ? cosineSimilarity(query, vector) : 0;
      });
    },

    async similarities(texts, references) {
      if (texts.length === 0 || references.length === 0) return texts.map(() => []);
      const vectors = await embed([...references, ...texts]);
      const refs = vectors.slice(0, references.length);
      return vectors
        .slice(references.length)
        .map((vector) => refs.map((reference) => cosineSimilarity(vector, reference)));
    },

    async backfill() {
      const pending = store.articlesWithoutEmbedding(modelId).map((article) => ({
        workflowId: article.workflowId,
        text:
          semanticArticleText({
            title: stringOrNull(article.seo.title) ?? article.title,
            metaDescription: stringOrNull(article.seo.metaDescription)
          }) || article.topic
      }));
      for (let start = 0; start < pending.length; start += BATCH_SIZE) {
        const batch = pending.slice(start, start + BATCH_SIZE);
        const vectors = await embed(batch.map((article) => article.text));
        batch.forEach((article, index) => {
          store.put({
            kind: "article",
            refId: article.workflowId,
            model: modelId,
            vector: vectors[index]!,
            textHash: hashText(article.text)
          });
        });
      }
      return { model: modelId, embedded: pending.length };
    }
  };
}

const stringOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

/**
 * The embeddings provider and model of `OPENBLOG_EMBEDDINGS_PROVIDER`; undefined when it is
 * `none`. A provider named but not configured fails each call (like an unconfigured LLM), so
 * commands that never embed still work.
 */
export function createEmbeddingProvider(
  config: EnvSchema,
  logger?: ILogger
): { provider: EmbeddingProvider; model: string } | undefined {
  switch (config.OPENBLOG_EMBEDDINGS_PROVIDER) {
    case "none":
      return undefined;
    case "local": {
      // The image ships the model; a source checkout without `npm run models:fetch` runs without
      // semantic checks rather than failing every run.
      const modelDir = config.OPENBLOG_EMBEDDINGS_MODEL_DIR ?? defaultLocalModelDir();
      if (!localModelAvailable(modelDir)) {
        logger?.warn("Local embeddings model not found: semantic duplicate checks are off", {
          modelDir,
          fix: "npm run models:fetch"
        });
        return undefined;
      }
      return { provider: new LocalEmbeddingProvider({ modelDir }), model: LOCAL_EMBEDDING_MODEL };
    }
    case "ollama":
      return {
        provider: new OllamaProvider({
          baseUrl: config.OLLAMA_BASE_URL,
          model: config.OLLAMA_MODEL,
          embeddingModel: config.OLLAMA_EMBEDDING_MODEL
        }),
        model: config.OLLAMA_EMBEDDING_MODEL ?? DEFAULT_OLLAMA_EMBEDDING_MODEL
      };
    case "openai-compatible": {
      const model = config.OPENAI_COMPATIBLE_EMBEDDING_MODEL ?? config.OPENAI_COMPATIBLE_MODEL;
      if (!config.OPENAI_COMPATIBLE_BASE_URL || !model) {
        const message =
          "OPENBLOG_EMBEDDINGS_PROVIDER=openai-compatible needs OPENAI_COMPATIBLE_BASE_URL and OPENAI_COMPATIBLE_EMBEDDING_MODEL (or OPENAI_COMPATIBLE_MODEL)";
        return {
          provider: {
            id: "openai-compatible",
            embed: () =>
              Promise.reject(
                new ProviderError({
                  kind: "auth",
                  message,
                  provider: "openai-compatible",
                  retryable: false
                })
              )
          },
          model: model ?? "unset"
        };
      }
      return {
        provider: new OpenAICompatibleProvider({
          baseUrl: config.OPENAI_COMPATIBLE_BASE_URL,
          apiKey: config.OPENAI_COMPATIBLE_API_KEY,
          model: config.OPENAI_COMPATIBLE_MODEL,
          embeddingModel: model,
          headers: config.OPENAI_COMPATIBLE_HEADERS
        }),
        model
      };
    }
  }
}
