import { sniffImageType } from "./http";
import type {
  GeneratedImage,
  GeneratorId,
  ImageDownloader,
  ImageGenerator,
  StockImage,
  StockImageSource
} from "./types";

/** How a cover is found (ADR-066); `stock-then-ai` generates one only when no photo fits. */
export const IMAGE_STRATEGIES = ["off", "stock", "ai", "stock-then-ai"] as const;
export type ImageStrategy = (typeof IMAGE_STRATEGIES)[number];

/** Narrower photos than this are not used as covers (when the source says how wide they are). */
export const MIN_COVER_WIDTH = 800;
/** Downloads tried per source before moving on to the next one. */
const MAX_DOWNLOADS_PER_SOURCE = 3;

/**
 * Similarity of the subject with each text, from 0 to 1, in order: embeddings when available,
 * shared words otherwise.
 */
export type RelevanceScorer = (subject: string, texts: string[]) => Promise<number[]>;

export interface CoverRequest {
  /** Words to search the stock sources with (English works best with them). */
  query: string;
  /** What to ask an image model for. */
  prompt: string;
  /** What the cover should be about (title, keyword): what relevance is measured against. */
  subject: string;
}

export interface FindCoverOptions {
  strategy: ImageStrategy;
  /** Tried in order; a failing source is skipped. */
  sources: StockImageSource[];
  generator?: ImageGenerator;
  download: ImageDownloader;
  scorer: RelevanceScorer;
  minRelevance: number;
  /** Whether the target can show an image from its source's address (not WordPress). */
  allowHotlink: boolean;
  logger?: {
    info(message: string, data?: object): void;
    warn(message: string, data?: object): void;
  };
}

export type CoverChoice =
  | {
      kind: "stock";
      image: StockImage;
      relevance: number;
      /** The downloaded file; null for a hotlinked image. */
      bytes: Uint8Array | null;
      contentType: string | null;
    }
  | { kind: "generated"; image: GeneratedImage; generator: GeneratorId };

/** What an image is about, as its relevance is judged. */
export function stockImageText(image: StockImage): string {
  return [image.title, image.description, image.tags.slice(0, 12).join(", ")]
    .filter((part) => part && part.trim())
    .join(". ");
}

const words = (text: string) =>
  new Set((text.toLowerCase().match(/\p{L}[\p{L}\p{N}]{2,}/gu) ?? []).filter(Boolean));

/** Share of the subject's words (3 letters or more) found in each text: the fallback scorer. */
export const wordRelevance: RelevanceScorer = async (subject, texts) => {
  const wanted = words(subject);
  return texts.map((text) => {
    if (wanted.size === 0) return 0;
    const have = words(text);
    let shared = 0;
    for (const word of wanted) if (have.has(word)) shared += 1;
    return shared / wanted.size;
  });
};

/**
 * A cover for an article: the most relevant photo of the first source that has one at or above
 * `minRelevance`, then (strategy `ai`, or `stock-then-ai` when no photo fits) a generated image.
 * Null when nothing fits; sources and generators that fail are logged and skipped, so this only
 * throws for an unexpected bug.
 */
export async function findCover(
  request: CoverRequest,
  options: FindCoverOptions
): Promise<CoverChoice | null> {
  const { logger } = options;
  if (options.strategy === "off") return null;

  if (options.strategy !== "ai") {
    for (const source of options.sources) {
      const choice = await fromSource(source, request, options).catch((error: unknown) => {
        logger?.warn("Cover image source failed", {
          source: source.id,
          error: error instanceof Error ? error.message : String(error)
        });
        return null;
      });
      if (choice) return choice;
    }
  }

  if (options.strategy === "stock" || !options.generator) return null;
  try {
    const image = await options.generator.generate(request.prompt);
    return { kind: "generated", image, generator: options.generator.id };
  } catch (error) {
    logger?.warn("Cover image generation failed", {
      generator: options.generator.id,
      error: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
}

async function fromSource(
  source: StockImageSource,
  request: CoverRequest,
  options: FindCoverOptions
): Promise<CoverChoice | null> {
  const found = (await source.search(request.query)).filter(
    (image) =>
      (options.allowHotlink || !image.hotlinkOnly) &&
      (image.width === null || image.width >= MIN_COVER_WIDTH) &&
      (image.width === null || image.height === null || image.width >= image.height)
  );
  if (found.length === 0) return null;

  const scores = await options.scorer(request.subject, found.map(stockImageText));
  const ranked = found
    .map((image, index) => ({ image, relevance: scores[index] ?? 0, index }))
    .filter((entry) => entry.relevance >= options.minRelevance)
    .sort((a, b) => b.relevance - a.relevance || a.index - b.index);
  options.logger?.info("Cover image candidates", {
    source: source.id,
    found: found.length,
    relevant: ranked.length,
    best: ranked[0]?.relevance ?? Math.max(0, ...scores)
  });

  for (const { image, relevance } of ranked.slice(0, MAX_DOWNLOADS_PER_SOURCE)) {
    if (image.hotlinkOnly) {
      await source.markUsed?.(image);
      return { kind: "stock", image, relevance, bytes: null, contentType: null };
    }
    try {
      const file = await options.download(image.url);
      const contentType = sniffImageType(file.bytes);
      if (!contentType) throw new Error("the file is not a JPEG, PNG or WebP image");
      await source.markUsed?.(image);
      return { kind: "stock", image, relevance, bytes: file.bytes, contentType };
    } catch (error) {
      options.logger?.warn("Cover image download failed", {
        source: source.id,
        id: image.id,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
  return null;
}
