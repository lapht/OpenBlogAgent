import { z } from "zod";

import { requestJson } from "./http";
import type { HttpFetch, StockImage, StockImageSource } from "./types";

export const UNSPLASH_API = "https://api.unsplash.com";
export const UNSPLASH_LICENSE_URL = "https://unsplash.com/license";
/** Unsplash asks every link back to it to carry these parameters. */
export const UNSPLASH_REFERRAL = "utm_source=openblogagent&utm_medium=referral";

const withReferral = (url: string) => `${url}${url.includes("?") ? "&" : "?"}${UNSPLASH_REFERRAL}`;

const responseSchema = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      width: z.number().optional(),
      height: z.number().optional(),
      description: z.string().nullable().optional(),
      alt_description: z.string().nullable().optional(),
      urls: z.object({ regular: z.string().url() }),
      links: z.object({ html: z.string().url(), download_location: z.string().url() }),
      user: z.object({ name: z.string(), links: z.object({ html: z.string().url() }) }),
      tags: z.array(z.object({ title: z.string() }).passthrough()).optional()
    })
  )
});

/**
 * Unsplash, with a free access key. Its API terms ask to show the photo from Unsplash's own
 * address (`hotlinkOnly`) and to report each use (`markUsed`).
 */
export function createUnsplashSource(options: {
  accessKey: string;
  http?: HttpFetch;
  perPage?: number;
}): StockImageSource {
  const http = options.http ?? fetch;
  const headers = { Authorization: `Client-ID ${options.accessKey}`, "Accept-Version": "v1" };
  const downloads = new Map<string, string>();
  return {
    id: "unsplash",
    async search(query) {
      const params = new URLSearchParams({
        query,
        per_page: String(options.perPage ?? 15),
        orientation: "landscape",
        content_filter: "high"
      });
      const body = responseSchema.parse(
        await requestJson("unsplash", http, `${UNSPLASH_API}/search/photos?${params.toString()}`, {
          headers
        })
      );
      return body.results.map((photo): StockImage => {
        downloads.set(photo.id, photo.links.download_location);
        return {
          source: "unsplash",
          id: photo.id,
          title: photo.alt_description?.trim() || photo.description?.trim() || null,
          description: photo.description?.trim() || null,
          tags: (photo.tags ?? []).map((tag) => tag.title),
          url: photo.urls.regular,
          pageUrl: withReferral(photo.links.html),
          creator: photo.user.name,
          creatorUrl: withReferral(photo.user.links.html),
          license: "unsplash",
          licenseVersion: null,
          licenseUrl: UNSPLASH_LICENSE_URL,
          provider: null,
          width: photo.width ?? null,
          height: photo.height ?? null,
          hotlinkOnly: true
        };
      });
    },
    async markUsed(image) {
      const location = downloads.get(image.id);
      if (location) await requestJson("unsplash", http, location, { headers });
    }
  };
}
