import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { createCoverAgent } from "@openblog/agents";
import { resolveDataDir, type EnvSchema } from "@openblog/config";
import type { CoverImagePort, CoverImageRecord } from "@openblog/graph";
import {
  createCloudflareGenerator,
  createOpenAIImageGenerator,
  createOpenverseSource,
  createPexelsSource,
  createUnsplashSource,
  findCover,
  IMAGE_EXTENSIONS,
  licenseLabel,
  UNSPLASH_REFERRAL,
  wordRelevance,
  type HttpFetch,
  type ImageDownloader,
  type ImageGenerator,
  type RelevanceScorer,
  type StockImageSource,
  type StockSourceId
} from "@openblog/images";
import type { ILogger } from "@openblog/logger";
import type { ContentFetcher } from "@openblog/research";

import type { SemanticIndex } from "./semantic";

/** Image files downloaded for a cover, at most. */
export const MAX_COVER_BYTES = 10_000_000;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

const SITES: Record<StockSourceId, { name: string; url: string }> = {
  openverse: { name: "Openverse", url: "https://openverse.org" },
  pexels: { name: "Pexels", url: "https://www.pexels.com" },
  unsplash: { name: "Unsplash", url: `https://unsplash.com/?${UNSPLASH_REFERRAL}` }
};

export interface CoverImageServiceOptions {
  config: EnvSchema;
  /** The SSRF-safe fetcher: every image file is downloaded through it. */
  fetcher: ContentFetcher;
  /** Ranks photos by meaning when embeddings are on; by shared words otherwise. */
  semantic?: SemanticIndex;
  /** The default publisher: WordPress needs a copy of the image, so Unsplash is not used for it. */
  publisherId?: string;
  logger: ILogger;
  /** `fetch` for the image APIs (tests). */
  http?: HttpFetch;
}

/** The image model of the settings: Cloudflare Workers AI first, then an OpenAI-compatible API. */
export function imageGenerator(
  config: EnvSchema,
  options: { http?: HttpFetch; download?: ImageDownloader } = {}
): ImageGenerator | undefined {
  if (config.OPENBLOG_CLOUDFLARE_ACCOUNT_ID && config.OPENBLOG_CLOUDFLARE_API_TOKEN) {
    return createCloudflareGenerator({
      accountId: config.OPENBLOG_CLOUDFLARE_ACCOUNT_ID,
      apiToken: config.OPENBLOG_CLOUDFLARE_API_TOKEN,
      http: options.http
    });
  }
  if (config.OPENBLOG_IMAGE_API_BASE_URL && config.OPENBLOG_IMAGE_API_MODEL) {
    return createOpenAIImageGenerator({
      baseUrl: config.OPENBLOG_IMAGE_API_BASE_URL,
      model: config.OPENBLOG_IMAGE_API_MODEL,
      apiKey: config.OPENBLOG_IMAGE_API_KEY,
      costUsd: config.OPENBLOG_IMAGE_API_COST,
      http: options.http,
      download: options.download
    });
  }
  return undefined;
}

const isBudgetError = (error: unknown) =>
  error instanceof Error && error.name === "BudgetExceededError";

/**
 * Cover images (ADR-066): the model describes the photo wanted; Pexels, Unsplash (keys set) and
 * Openverse are searched in that order for a photo with an allowed license and enough relevance;
 * otherwise (strategy permitting) an image is generated. The file is kept in the data directory
 * for the publisher. Undefined with `OPENBLOG_IMAGE_STRATEGY=off`.
 */
export function createCoverImageService(
  options: CoverImageServiceOptions
): CoverImagePort | undefined {
  const { config, logger } = options;
  const strategy = config.OPENBLOG_IMAGE_STRATEGY;
  if (strategy === "off") return undefined;

  const download: ImageDownloader = async (url) => {
    const fetched = await options.fetcher.fetch({
      url,
      binary: { types: IMAGE_TYPES, maxBytes: MAX_COVER_BYTES }
    });
    if (!fetched.bytes) throw new Error("The fetcher returned no image bytes");
    return { bytes: fetched.bytes, contentType: fetched.contentType };
  };
  const sources: StockImageSource[] = [];
  if (config.OPENBLOG_PEXELS_API_KEY) {
    sources.push(
      createPexelsSource({ apiKey: config.OPENBLOG_PEXELS_API_KEY, http: options.http })
    );
  }
  if (config.OPENBLOG_UNSPLASH_ACCESS_KEY) {
    sources.push(
      createUnsplashSource({ accessKey: config.OPENBLOG_UNSPLASH_ACCESS_KEY, http: options.http })
    );
  }
  sources.push(
    createOpenverseSource({
      licenses: config.OPENBLOG_IMAGE_LICENSES,
      http: options.http,
      userAgent: config.OPENBLOG_FETCH_USER_AGENT
    })
  );
  const generator = imageGenerator(config, { http: options.http, download });
  const imagesDir = path.join(resolveDataDir(config), "images");

  const scorer: RelevanceScorer = async (subject, texts) => {
    if (options.semantic) {
      try {
        return (await options.semantic.similarities([subject], texts))[0] ?? [];
      } catch (error) {
        logger.warn("Cover images ranked by words: embeddings failed", {
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
    return wordRelevance(subject, texts);
  };

  const save = async (workflowId: string, bytes: Uint8Array, contentType: string) => {
    await mkdir(imagesDir, { recursive: true });
    const file = path.join(imagesDir, `${workflowId}.${IMAGE_EXTENSIONS[contentType] ?? "jpg"}`);
    await writeFile(file, bytes);
    return file;
  };

  return {
    async choose(input, { llm }) {
      const agent = createCoverAgent(llm);
      let brief;
      try {
        brief = await agent.brief({
          title: input.title,
          keyword: input.keyword,
          summary: input.summary,
          language: input.language
        });
      } catch (error) {
        if (isBudgetError(error)) throw error;
        logger.warn("Cover image brief failed: no cover", {
          error: error instanceof Error ? error.message : String(error)
        });
        return { cover: null };
      }

      const choice = await findCover(
        {
          query: brief.query,
          prompt: brief.prompt,
          // Embeddings compare meaning across languages; shared words need the search words.
          subject: options.semantic ? `${brief.query}\n${input.title}` : brief.query
        },
        {
          strategy,
          sources,
          generator,
          download,
          scorer,
          minRelevance: config.OPENBLOG_IMAGE_MIN_RELEVANCE,
          allowHotlink: options.publisherId !== "wordpress",
          logger
        }
      );
      if (!choice) return { cover: null };

      const common = { query: brief.query, prompt: null, model: null, relevance: null, costUsd: 0 };
      if (choice.kind === "generated") {
        const file = await save(input.workflowId, choice.image.bytes, choice.image.contentType);
        const cover: CoverImageRecord = {
          ...common,
          kind: "generated",
          source: choice.generator,
          file,
          url: null,
          contentType: choice.image.contentType,
          alt: brief.alt,
          title: null,
          pageUrl: null,
          creator: null,
          creatorUrl: null,
          license: null,
          licenseLabel: null,
          licenseUrl: null,
          site: null,
          siteUrl: null,
          model: choice.image.model,
          prompt: brief.prompt,
          costUsd: choice.image.costUsd
        };
        return { cover };
      }

      const { image } = choice;
      let alt: string;
      try {
        alt = await agent.alt({
          articleTitle: input.title,
          image: { title: image.title, description: image.description, tags: image.tags },
          language: input.language
        });
      } catch (error) {
        if (isBudgetError(error)) throw error;
        alt = image.title ?? brief.alt;
      }
      const file =
        choice.bytes && choice.contentType
          ? await save(input.workflowId, choice.bytes, choice.contentType)
          : null;
      const cover: CoverImageRecord = {
        ...common,
        kind: "stock",
        source: image.source,
        file,
        url: image.url,
        contentType: choice.contentType ?? null,
        alt,
        title: image.title,
        pageUrl: image.pageUrl,
        creator: image.creator,
        creatorUrl: image.creatorUrl,
        license: image.license,
        licenseLabel: licenseLabel(image.license, image.licenseVersion),
        licenseUrl: image.licenseUrl,
        site: SITES[image.source].name,
        siteUrl: SITES[image.source].url,
        relevance: Math.round(choice.relevance * 1000) / 1000
      };
      return { cover };
    }
  };
}
