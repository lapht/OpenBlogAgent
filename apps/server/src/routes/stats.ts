import type { FastifyInstance, FastifyRequest } from "fastify";

import { PIXEL_GIF, TRACKER_PATH_PREFIX, type Application, type StatsService } from "@openblog/app";

import { ApiError } from "../errors";
import { createAuthGuard } from "../plugins/access";
import type { ApiKeyOption } from "../plugins/auth";
import { hostName, LOOPBACK_HOSTS } from "../plugins/local-first";

const PIXEL_PATH = /^\/t\/([0-9a-f-]{8,64})\.gif$/i;

/** Whether a request is for the tracker's pixel, the one path meant to be public (ADR-068). */
export const isTrackerRequest = (url: string): boolean =>
  url.split("?")[0]!.startsWith(TRACKER_PATH_PREFIX);

/** The client's address, for the in-memory rate limit only: never logged or stored. */
function clientAddress(request: FastifyRequest): string {
  const forwarded = request.headers["x-forwarded-for"];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
  return first || request.ip;
}

/**
 * The tracker's pixel, served without a session or key to any host, and the gate that keeps the
 * tracker's public host to that path: a request reaching it for anything else is not found.
 */
export function registerTracker(
  app: FastifyInstance,
  { application, allowedHosts }: { application: Application; allowedHosts: string[] }
): void {
  app.addHook("onRequest", async (request) => {
    const base = application.config.OPENBLOG_STATS_TRACKER_URL;
    if (!base || isTrackerRequest(request.url)) return;
    let publicHost: string | undefined;
    try {
      publicHost = new URL(base).hostname.toLowerCase();
    } catch {
      return;
    }
    const name = hostName(request.headers.host);
    const ownHosts = [
      ...LOOPBACK_HOSTS,
      ...allowedHosts.map((host) => host.toLowerCase()),
      ...(application.access?.allowedHosts() ?? [])
    ];
    // The tracker's address is the public face of the container: only the pixel answers there.
    if (name === publicHost && !ownHosts.includes(publicHost)) {
      throw new ApiError(404, "not_found", "Not found");
    }
  });

  app.get("/t/:file", { schema: { hide: true }, logLevel: "warn" }, async (request, reply) => {
    const match = PIXEL_PATH.exec(request.url.split("?")[0]!);
    const stats: StatsService | undefined = application.stats;
    if (match && stats) {
      stats.recordView({
        workflowId: match[1]!.toLowerCase(),
        referer: request.headers.referer,
        userAgent: request.headers["user-agent"],
        ip: clientAddress(request),
        purpose:
          (request.headers["sec-purpose"] as string | undefined) ??
          (request.headers.purpose as string | undefined)
      });
    }
    // Always the same answer: whether a view counted is not told, and nothing is set.
    return reply
      .header("content-type", "image/gif")
      .header("cache-control", "no-store, max-age=0")
      .header("cross-origin-resource-policy", "cross-origin")
      .header("referrer-policy", "no-referrer")
      .send(PIXEL_GIF);
  });
}

export interface StatsRoutesOptions {
  application: Application;
  apiKey?: ApiKeyOption;
}

/** What the statistics say (ADR-068), behind the dashboard's access like the other routes. */
export function registerStatsRoutes(
  app: FastifyInstance,
  { application, apiKey }: StatsRoutesOptions
): void {
  app.addHook("onRequest", createAuthGuard({ apiKey, access: application.access }));

  const service = (): StatsService => {
    const stats = application.stats;
    if (!stats) throw new ApiError(501, "not_available", "Statistics need the SQLite store");
    return stats;
  };

  app.get(
    "/stats",
    {
      schema: {
        summary: "How the articles perform",
        description:
          "Read-only (ADR-068): whether the tracker and Search Console are on, the last Search Console read, each published article's views (by referrer category), search clicks and impressions over the last 28 days, the subject and type weights selection uses, and the queries the blog appears for without an article.",
        tags: ["stats"]
      }
    },
    async () => service().report()
  );

  app.post(
    "/stats/search-console/check",
    {
      schema: {
        summary: "Test the Search Console connection",
        description:
          "Exchanges the service account key for a token and reads one row of the property, storing nothing. `ok: false` carries the reason.",
        tags: ["stats"]
      }
    },
    async () => {
      const started = Date.now();
      const target = "search-console";
      try {
        const { detail } = await service().checkSearchConsole();
        return { ok: true, target, latencyMs: Date.now() - started, detail };
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return { ok: false, target, latencyMs: Date.now() - started, detail };
      }
    }
  );
}
