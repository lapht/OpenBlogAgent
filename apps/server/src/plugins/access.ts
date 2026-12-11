import { createHash, timingSafeEqual } from "node:crypto";

import type { AccessService } from "@openblog/app";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { ApiError } from "../errors";
import type { ApiKeyOption } from "./auth";
import { hostName } from "./local-first";

export const SESSION_COOKIE = "openblog_session";
/** Header the dashboard sends on every call; a cross-site form or image cannot set it (CSRF). */
export const CSRF_HEADER = "x-openblog-request";

const digest = (value: string): Buffer => createHash("sha256").update(value).digest();

/** The key a request carries: `Authorization: Bearer <key>` or `X-API-Key`. */
function presentedKey(request: FastifyRequest): string | undefined {
  const header = request.headers.authorization;
  if (typeof header === "string") {
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (match) return match[1]!.trim();
  }
  const apiKey = request.headers["x-api-key"];
  return typeof apiKey === "string" ? apiKey : undefined;
}

export function sessionToken(request: FastifyRequest): string | undefined {
  const header = request.headers.cookie;
  if (typeof header !== "string") return undefined;
  for (const part of header.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === SESSION_COOKIE) return decodeURIComponent(value.join("="));
  }
  return undefined;
}

const isHttps = (request: FastifyRequest): boolean =>
  request.protocol === "https" || request.headers["x-forwarded-proto"] === "https";

export function setSessionCookie(
  request: FastifyRequest,
  reply: FastifyReply,
  session: { token: string; expiresAt: string } | undefined
): void {
  const attributes = [
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    ...(isHttps(request) ? ["Secure"] : [])
  ];
  reply.header(
    "set-cookie",
    session
      ? `${SESSION_COOKIE}=${encodeURIComponent(session.token)}; ${attributes.join("; ")}; Expires=${new Date(session.expiresAt).toUTCString()}`
      : `${SESSION_COOKIE}=; ${attributes.join("; ")}; Max-Age=0`
  );
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** A browser request that changes state must come from this origin and carry the dashboard's header. */
export function checkCsrf(request: FastifyRequest): void {
  if (SAFE_METHODS.has(request.method)) return;
  if (request.headers[CSRF_HEADER] !== "1") {
    throw new ApiError(403, "csrf", `Missing ${CSRF_HEADER} header`);
  }
  const origin = request.headers.origin;
  if (typeof origin === "string" && origin !== "null") {
    let originHost: string | undefined;
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      originHost = undefined;
    }
    if (originHost !== request.headers.host?.toLowerCase()) {
      throw new ApiError(403, "csrf", "Cross-origin request refused");
    }
  }
}

export interface AuthOptions {
  apiKey?: ApiKeyOption;
  access?: AccessService;
}

/**
 * Guards the API (ADR-047, ADR-056): the API key in a header (scripts), or the dashboard's session
 * cookie plus the CSRF checks. Without a key and without access, every request is refused (503).
 */
export function createAuthGuard({ apiKey, access }: AuthOptions) {
  const read = typeof apiKey === "function" ? apiKey : () => apiKey;
  return async (request: FastifyRequest): Promise<void> => {
    const presented = presentedKey(request);
    if (presented !== undefined) {
      // Read per request so a rotated key file takes effect without a restart.
      const key = read();
      if (!key) {
        throw new ApiError(503, "api_disabled", "The API is disabled: OPENBLOG_API_KEY is not set");
      }
      if (timingSafeEqual(digest(presented), digest(key))) return;
      throw new ApiError(401, "unauthorized", "Missing or invalid API key", {
        "www-authenticate": "Bearer"
      });
    }
    if (access && access.verifySession(sessionToken(request))) {
      checkCsrf(request);
      return;
    }
    if (!read() && !access) {
      throw new ApiError(503, "api_disabled", "The API is disabled: OPENBLOG_API_KEY is not set");
    }
    throw new ApiError(401, "unauthorized", "Sign in, or send the API key", {
      "www-authenticate": "Bearer"
    });
  };
}

/** Failed attempts per client address in a sliding window; beyond the limit, 429. */
export function createAttemptLimiter(limit = 10, windowMs = 15 * 60_000, now = Date.now) {
  const failures = new Map<string, number[]>();
  const recent = (key: string) =>
    (failures.get(key) ?? []).filter((time) => now() - time < windowMs);
  return {
    check(key: string): void {
      const list = recent(key);
      failures.set(key, list);
      if (list.length >= limit) {
        throw new ApiError(429, "too_many_attempts", "Too many attempts; wait a few minutes", {
          "retry-after": String(Math.ceil(windowMs / 1000))
        });
      }
    },
    fail(key: string): void {
      failures.set(key, [...recent(key), now()]);
    },
    reset(key: string): void {
      failures.delete(key);
    }
  };
}

/** Paths a browser may load from any host while the server has no owner: the page and the claim. */
export function servedDuringSetup(request: FastifyRequest): boolean {
  const path = request.url.split("?")[0]!;
  if (request.method === "POST") return path === "/setup/claim";
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  return (
    path === "/" ||
    path === "/index.html" ||
    path === "/styles.css" ||
    path.startsWith("/assets/") ||
    path === "/health" ||
    path === "/version" ||
    path === "/auth/session"
  );
}

/**
 * `GET /auth/session`, `POST /setup/claim`, `POST /auth/login`, `POST /auth/logout`,
 * `POST /setup/complete` (ADR-056).
 */
export function registerAccessRoutes(
  app: FastifyInstance,
  {
    access,
    apiKey,
    onSetupCode
  }: AuthOptions & { access: AccessService; onSetupCode: (code: string) => void }
): void {
  const limiter = createAttemptLimiter();
  const guard = createAuthGuard({ access, apiKey });
  const clientKey = (request: FastifyRequest) => request.ip;
  const asApiError = (error: unknown): never => {
    if (error instanceof Error && error.name === "AccessError") {
      const code = (error as Error & { code: string }).code;
      const status =
        code === "already_claimed" || code === "not_claimed"
          ? 409
          : code === "weak_password"
            ? 400
            : 401;
      throw new ApiError(status, code, error.message);
    }
    throw error;
  };
  const body = (properties: Record<string, unknown>, required: string[]) => ({
    body: { type: "object", additionalProperties: false, required, properties }
  });

  app.get("/auth/session", { schema: { hide: true } }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const status = access.status();
    if (!status.claimed) {
      // The code is printed once, when it is created; a reset from the CLI makes a new one here.
      const setup = access.setupCode();
      if (setup?.fresh) onSetupCode(setup.code);
    }
    const authenticated = await guard(request).then(
      () => true,
      () => false
    );
    return { authenticated, claimed: status.claimed, setupCompleted: status.setupCompleted };
  });

  app.post(
    "/setup/claim",
    {
      preHandler: async (request) => checkCsrf(request),
      schema: {
        hide: true,
        ...body(
          {
            code: { type: "string", maxLength: 64 },
            password: { type: "string", maxLength: 1024 }
          },
          ["code", "password"]
        )
      }
    },
    async (request, reply) => {
      const { code, password } = request.body as { code: string; password: string };
      limiter.check(clientKey(request));
      let session;
      try {
        session = access.claim({ code, password, host: hostName(request.headers.host) });
      } catch (error) {
        if (error instanceof Error && (error as { code?: string }).code === "invalid_code") {
          limiter.fail(clientKey(request));
        }
        return asApiError(error);
      }
      limiter.reset(clientKey(request));
      setSessionCookie(request, reply, session);
      return { authenticated: true, claimed: true, setupCompleted: access.status().setupCompleted };
    }
  );

  app.post(
    "/auth/login",
    {
      preHandler: async (request) => checkCsrf(request),
      schema: {
        hide: true,
        ...body({ password: { type: "string", maxLength: 1024 } }, ["password"])
      }
    },
    async (request, reply) => {
      const { password } = request.body as { password: string };
      limiter.check(clientKey(request));
      let session;
      try {
        session = access.login(password);
      } catch (error) {
        limiter.fail(clientKey(request));
        return asApiError(error);
      }
      limiter.reset(clientKey(request));
      setSessionCookie(request, reply, session);
      return { authenticated: true, claimed: true, setupCompleted: access.status().setupCompleted };
    }
  );

  app.post(
    "/auth/logout",
    { schema: { hide: true }, preHandler: async (request) => checkCsrf(request) },
    async (request, reply) => {
      access.logout(sessionToken(request));
      setSessionCookie(request, reply, undefined);
      return { authenticated: false };
    }
  );

  app.post("/setup/complete", { schema: { hide: true }, onRequest: guard }, async () => {
    access.completeSetup();
    return access.status();
  });
}
