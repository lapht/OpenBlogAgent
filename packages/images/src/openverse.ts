import { z } from "zod";

import { requestJson } from "./http";
import { licenseAllowed, type LicensePolicy } from "./licenses";
import type { HttpFetch, StockImage, StockImageSource } from "./types";

export const OPENVERSE_API = "https://api.openverse.org/v1";

const resultSchema = z.object({
  id: z.string(),
  title: z.string().nullable().optional(),
  url: z.string().url(),
  foreign_landing_url: z.string().url().nullable().optional(),
  creator: z.string().nullable().optional(),
  creator_url: z.string().nullable().optional(),
  license: z.string(),
  license_version: z.string().nullable().optional(),
  license_url: z.string().nullable().optional(),
  provider: z.string().nullable().optional(),
  source: z.string().nullable().optional(),
  tags: z
    .array(z.object({ name: z.string() }).passthrough())
    .nullable()
    .optional(),
  width: z.number().nullable().optional(),
  height: z.number().nullable().optional(),
  mature: z.boolean().optional()
});
const responseSchema = z.object({ results: z.array(z.unknown()) });

/** `license_type` of the Openverse API for a policy; `any` asks for nothing. */
const LICENSE_TYPES: Record<LicensePolicy, string | null> = {
  "commercial-modification": "commercial,modification",
  commercial: "commercial",
  any: null
};

/**
 * Openverse (Creative Commons search, no key): the default source (ADR-066). Only images whose
 * license the policy allows are returned, whatever the API answered.
 */
export function createOpenverseSource(options: {
  licenses: LicensePolicy;
  http?: HttpFetch;
  baseUrl?: string;
  userAgent?: string;
  perPage?: number;
}): StockImageSource {
  const http = options.http ?? fetch;
  return {
    id: "openverse",
    async search(query) {
      const params = new URLSearchParams({
        q: query,
        page_size: String(options.perPage ?? 20),
        mature: "false",
        aspect_ratio: "wide"
      });
      const licenseType = LICENSE_TYPES[options.licenses];
      if (licenseType) params.set("license_type", licenseType);
      const body = responseSchema.parse(
        await requestJson(
          "openverse",
          http,
          `${options.baseUrl ?? OPENVERSE_API}/images/?${params.toString()}`,
          {
            headers: {
              Accept: "application/json",
              ...(options.userAgent ? { "User-Agent": options.userAgent } : {})
            }
          }
        )
      );
      const images: StockImage[] = [];
      for (const raw of body.results) {
        const parsed = resultSchema.safeParse(raw);
        if (!parsed.success || parsed.data.mature) continue;
        const result = parsed.data;
        if (!licenseAllowed(result.license, options.licenses)) continue;
        images.push({
          source: "openverse",
          id: result.id,
          title: result.title?.trim() || null,
          description: null,
          tags: (result.tags ?? []).map((tag) => tag.name).filter(Boolean),
          url: result.url,
          pageUrl: result.foreign_landing_url ?? `https://openverse.org/image/${result.id}`,
          creator: result.creator?.trim() || null,
          creatorUrl: result.creator_url?.startsWith("http") ? result.creator_url : null,
          license: result.license.toLowerCase(),
          licenseVersion: result.license_version ?? null,
          licenseUrl: result.license_url?.startsWith("http") ? result.license_url : null,
          provider: result.source ?? result.provider ?? null,
          width: result.width ?? null,
          height: result.height ?? null,
          hotlinkOnly: false
        });
      }
      return images;
    }
  };
}
