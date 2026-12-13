import { z } from "zod";

import { requestJson, sniffImageType } from "./http";
import {
  ImageSourceError,
  type HttpFetch,
  type ImageDownloader,
  type ImageGenerator
} from "./types";

export const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";
export const DEFAULT_CLOUDFLARE_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
/** Steps of FLUX.1 schnell: 4 is its default and enough for a cover. */
const FLUX_STEPS = 4;
/**
 * List price of FLUX.1 schnell on Workers AI (USD): per 512x512 tile and per step. A 1024x1024
 * image is 4 tiles. The free daily allocation is not deducted: the estimate is an upper bound.
 */
const FLUX_TILE_USD = 0.0000528;
const FLUX_STEP_USD = 0.0001056;
export const CLOUDFLARE_FLUX_COST_USD = 4 * FLUX_TILE_USD + FLUX_STEPS * FLUX_STEP_USD;

const decode = (source: string, base64: string) => {
  const bytes = new Uint8Array(Buffer.from(base64, "base64"));
  const contentType = sniffImageType(bytes);
  if (!contentType) throw new ImageSourceError(source, "returned something that is not an image");
  return { bytes, contentType };
};

/** Cloudflare Workers AI text-to-image (FLUX.1 schnell by default), with an account id and a token. */
export function createCloudflareGenerator(options: {
  accountId: string;
  apiToken: string;
  model?: string;
  http?: HttpFetch;
}): ImageGenerator {
  const http = options.http ?? fetch;
  const model = options.model ?? DEFAULT_CLOUDFLARE_IMAGE_MODEL;
  return {
    id: "cloudflare",
    model,
    async generate(prompt) {
      const body = z.object({ result: z.object({ image: z.string().min(1) }) }).safeParse(
        await requestJson(
          "cloudflare",
          http,
          `${CLOUDFLARE_API}/accounts/${encodeURIComponent(options.accountId)}/ai/run/${model}`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${options.apiToken}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ prompt, steps: FLUX_STEPS })
          },
          60_000
        )
      );
      if (!body.success) throw new ImageSourceError("cloudflare", "returned no image");
      return {
        ...decode("cloudflare", body.data.result.image),
        model,
        costUsd: model === DEFAULT_CLOUDFLARE_IMAGE_MODEL ? CLOUDFLARE_FLUX_COST_USD : 0
      };
    }
  };
}

/** An OpenAI-compatible `/images/generations` endpoint; its cost per image comes from the settings. */
export function createOpenAIImageGenerator(options: {
  baseUrl: string;
  model: string;
  apiKey?: string;
  size?: string;
  costUsd?: number;
  http?: HttpFetch;
  /** For endpoints that answer with an address rather than the bytes. */
  download?: ImageDownloader;
}): ImageGenerator {
  const http = options.http ?? fetch;
  return {
    id: "openai-compatible",
    model: options.model,
    async generate(prompt) {
      const body = z
        .object({
          data: z
            .array(z.object({ b64_json: z.string().optional(), url: z.string().url().optional() }))
            .min(1)
        })
        .safeParse(
          await requestJson(
            "openai-compatible",
            http,
            `${options.baseUrl.replace(/\/+$/, "")}/images/generations`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {})
              },
              body: JSON.stringify({
                model: options.model,
                prompt,
                n: 1,
                size: options.size ?? "1024x1024"
              })
            },
            120_000
          )
        );
      if (!body.success) throw new ImageSourceError("openai-compatible", "returned no image");
      const [first] = body.data.data;
      let image: { bytes: Uint8Array; contentType: string };
      if (first!.b64_json) image = decode("openai-compatible", first!.b64_json);
      else if (first!.url && options.download) image = await options.download(first!.url);
      else throw new ImageSourceError("openai-compatible", "returned no image");
      return { ...image, model: options.model, costUsd: options.costUsd ?? 0 };
    }
  };
}
