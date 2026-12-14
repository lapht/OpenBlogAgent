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

/**
 * Answers only requests whose `Host` is a loopback name, one of `allowedHosts` or a host learned
 * at setup, so a page on another site cannot reach the API through DNS rebinding, whatever key it
 * holds (ADR-047). While the server has no owner (ADR-056), any host may load the page and claim
 * it with the setup code, which only the container's log shows; nothing else is served to it.
 */
export function registerHostAllowlist(
  app: FastifyInstance,
  allowedHosts: string[],
  setup?: {
    learnedHosts: () => string[];
    unclaimed: () => boolean;
    servedDuringSetup: (request: FastifyRequest) => boolean;
  },
  /** Requests served whatever the host: the statistics pixel (ADR-068). */
  publicPath?: (request: FastifyRequest) => boolean
): void {
  const allowed = new Set([...LOOPBACK_HOSTS, ...allowedHosts.map((host) => host.toLowerCase())]);
  app.addHook("onRequest", async (request) => {
    const name = hostName(request.headers.host);
    if (name && allowed.has(name)) return;
    if (name && setup?.learnedHosts().includes(name)) return;
    if (name && setup?.unclaimed() && setup.servedDuringSetup(request)) return;
    if (publicPath?.(request)) return;
    throw new ApiError(
      421,
      "host_not_allowed",
      "This host name is not served; add it to OPENBLOG_ALLOWED_HOSTS to allow it"
    );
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
