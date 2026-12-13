import { z } from "zod";

import { requestJson } from "./http";
import type { HttpFetch, StockImageSource } from "./types";

export const PEXELS_API = "https://api.pexels.com/v1";
export const PEXELS_LICENSE_URL = "https://www.pexels.com/license/";

const responseSchema = z.object({
  photos: z.array(
    z.object({
      id: z.number(),
      width: z.number().optional(),
      height: z.number().optional(),
      url: z.string().url(),
      photographer: z.string().optional(),
      photographer_url: z.string().optional(),
      alt: z.string().nullable().optional(),
      src: z.object({ large2x: z.string().url(), large: z.string().url().optional() })
    })
  )
});

/** Pexels, with a free key: the Pexels License allows commercial use and modification. */
export function createPexelsSource(options: {
  apiKey: string;
  http?: HttpFetch;
  perPage?: number;
}): StockImageSource {
  const http = options.http ?? fetch;
  return {
    id: "pexels",
    async search(query) {
      const params = new URLSearchParams({
        query,
        per_page: String(options.perPage ?? 15),
        orientation: "landscape"
      });
      const body = responseSchema.parse(
        await requestJson("pexels", http, `${PEXELS_API}/search?${params.toString()}`, {
          headers: { Authorization: options.apiKey, Accept: "application/json" }
        })
      );
      return body.photos.map((photo) => ({
        source: "pexels" as const,
        id: String(photo.id),
        title: photo.alt?.trim() || null,
        description: photo.alt?.trim() || null,
        tags: [],
        url: photo.src.large2x,
        pageUrl: photo.url,
        creator: photo.photographer?.trim() || null,
        creatorUrl: photo.photographer_url?.startsWith("http") ? photo.photographer_url : null,
        license: "pexels",
        licenseVersion: null,
        licenseUrl: PEXELS_LICENSE_URL,
        provider: null,
        width: photo.width ?? null,
        height: photo.height ?? null,
        hotlinkOnly: false
      }));
    }
  };
}
