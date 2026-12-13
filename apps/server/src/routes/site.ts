import type { FastifyInstance } from "fastify";

import type { Application, SitePostService } from "@openblog/app";

import { ApiError } from "../errors";
import { createAuthGuard } from "../plugins/access";
import type { ApiKeyOption } from "../plugins/auth";

export interface SiteRoutesOptions {
  application: Application;
  apiKey?: ApiKeyOption;
}

/** The blog's live posts that new articles may link to (ADR-065). */
export function registerSiteRoutes(
  app: FastifyInstance,
  { application, apiKey }: SiteRoutesOptions
): void {
  app.addHook("onRequest", createAuthGuard({ apiKey, access: application.access }));

  const service = (): SitePostService => {
    const sitePosts = application.sitePosts;
    if (!sitePosts) {
      throw new ApiError(501, "not_available", "The blog's posts need the SQLite store");
    }
    return sitePosts;
  };

  app.get(
    "/site/posts",
    {
      schema: {
        summary: "The blog's live posts",
        description:
          "The posts read from the default publisher (WordPress or Ghost), the older ones included, that new articles may link to. The scheduler reads them again once a day; `lastSync` tells when, and why the latest read failed.",
        tags: ["site"],
        querystring: {
          type: "object",
          properties: { limit: { type: "integer", minimum: 1, maximum: 1000, default: 100 } }
        }
      }
    },
    async (request) => {
      const { limit } = request.query as { limit?: number };
      const sitePosts = service();
      return { ...sitePosts.status(), items: sitePosts.list(limit ?? 100) };
    }
  );

  app.post(
    "/site/sync",
    {
      schema: {
        summary: "Read the blog's posts now",
        description:
          "Lists the live posts of the default publisher and replaces the stored list. `status` is `synced`, `unsupported` (the publisher has no addresses, e.g. Markdown) or `failed` (the previous list stays).",
        tags: ["site"]
      }
    },
    async () => service().sync()
  );
}
