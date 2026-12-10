import type { FastifyInstance, FastifyRequest } from "fastify";

import { ApiError } from "../errors";

/** Loopback names, always allowed in the `Host` header. */
export const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "::1"] as const;

/** The host name of a `Host` header without port or IPv6 brackets, lower case; undefined if malformed. */
export function hostName(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const value = header.trim().toLowerCase();
  const bracketed = /^\[([0-9a-f:.]+)\](?::\d+)?$/.exec(value);
  if (bracketed) return bracketed[1];
  const plain = /^([a-z0-9.-]+)(?::\d+)?$/.exec(value);
  return plain?.[1];
}

const LOOPBACK_ADDRESS = /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/;

/** True when the TCP peer is this machine. */
export const isLoopbackRequest = (request: FastifyRequest): boolean =>
  LOOPBACK_ADDRESS.test(request.socket.remoteAddress ?? "");

/**
 * Answers only requests whose `Host` is a loopback name or one of `allowedHosts`, so a page on
 * another site cannot reach the API through DNS rebinding, whatever key it holds (ADR-047).
 */
export function registerHostAllowlist(app: FastifyInstance, allowedHosts: string[]): void {
  const allowed = new Set([...LOOPBACK_HOSTS, ...allowedHosts.map((host) => host.toLowerCase())]);
  app.addHook("onRequest", async (request) => {
    const name = hostName(request.headers.host);
    if (!name || !allowed.has(name)) {
      throw new ApiError(
        421,
        "host_not_allowed",
        "This host name is not served; add it to OPENBLOG_ALLOWED_HOSTS to allow it"
      );
    }
  });
}

/** Headers that keep the dashboard out of frames and other origins' scripts. */
export const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin"
};

export function registerSecurityHeaders(app: FastifyInstance): void {
  app.addHook("onSend", async (_request, reply, payload) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      if (!reply.hasHeader(name)) reply.header(name, value);
    }
    return payload;
  });
}

/**
 * `GET /setup/api-key`: the key generated at this start, for the dashboard's first-run screen.
 * Only from this machine (TCP peer on loopback), only for a generated key (never an
 * OPENBLOG_API_KEY), and only once: after the first answer it is 404 like any unknown route.
 */
export function registerFirstRunRoute(
  app: FastifyInstance,
  generatedKey: string | undefined
): void {
  let pending = generatedKey;
  app.get("/setup/api-key", { schema: { hide: true } }, async (request, reply) => {
    if (!pending || !isLoopbackRequest(request)) {
      throw new ApiError(404, "not_found", "Not found");
    }
    const key = pending;
    pending = undefined;
    reply.header("cache-control", "no-store");
    return { apiKey: key, shownOnce: true };
  });
}
