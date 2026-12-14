import swagger from "@fastify/swagger";
import fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";

import type { Application } from "@openblog/app";
import { getPinoLogger, logger } from "@openblog/logger";
import { DEFAULT_REQUEST_ID_HEADER, OPENBLOG_NAME, OPENBLOG_VERSION } from "@openblog/shared";

import type { ApiKeyOption } from "./plugins/auth";
import { registerAccessRoutes, servedDuringSetup } from "./plugins/access";
import { registerCors } from "./plugins/cors";
import { locateDashboard, registerDashboard } from "./plugins/dashboard";
import { registerErrorHandler } from "./plugins/error-handler";
import { registerHostAllowlist, registerSecurityHeaders } from "./plugins/local-first";
import { registerHealthRoute } from "./routes/health";
import { registerProfileRoutes } from "./routes/profile";
import { registerSiteRoutes } from "./routes/site";
import { isTrackerRequest, registerStatsRoutes, registerTracker } from "./routes/stats";
import { registerRunRoutes } from "./routes/runs";
import { registerSecretRoutes } from "./routes/secrets";
import { registerSettingsRoutes } from "./routes/settings";
import { registerSetupRoutes, type SetupRoutesOptions } from "./routes/setup";
import { registerTopicRoutes } from "./routes/topics";
import { registerVersionRoute, type VersionPayload } from "./routes/version";
import { RunQueue } from "./run-queue";

declare module "fastify" {
  interface FastifyInstance {
    application?: Application;
  }
}

export interface BuildServerOptions {
  version?: VersionPayload;
  /** Application built by `createApplication`; disposed when the server closes. */
  application?: Application;
  /** Key the run endpoints require (or a function returning the current one). Without it they answer 503. */
  apiKey?: ApiKeyOption;
  /** `Host` names answered besides localhost, 127.0.0.1 and ::1; any other gets 421. */
  allowedHosts?: string[];
  /** Replaces the OpenRouter price list request of the setup wizard (tests). */
  fetchPrices?: SetupRoutesOptions["fetchPrices"];
  /** Called with the setup code when one is created (ADR-056); `main.ts` prints it to the log. */
  onSetupCode?: (code: string) => void;
  /** Origins allowed to call the server from a browser; none by default. */
  corsOrigins?: string[];
  /**
   * Directory of the built dashboard served under `/`; default: `@openblog/dashboard`'s `dist`
   * when it was built. `false` serves no dashboard.
   */
  dashboardRoot?: string | false;
  /** Runs executed at once, and runs allowed to wait for a free slot. */
  queue?: { concurrency?: number; maxQueued?: number };
}

export const buildServer = async (options?: BuildServerOptions): Promise<FastifyInstance> => {
  const app = fastify({
    // The shared logger: same redaction and destination as the CLI.
    loggerInstance: getPinoLogger() as FastifyBaseLogger,
    requestIdHeader: DEFAULT_REQUEST_ID_HEADER,
    genReqId: () => randomUUID(),
    // Reject unknown body fields instead of silently dropping them (Fastify's default).
    ajv: { customOptions: { removeAdditional: false } }
  });

  const { application } = options ?? {};
  const version = options?.version ?? { name: OPENBLOG_NAME, version: OPENBLOG_VERSION };
  const queue = new RunQueue({
    concurrency: options?.queue?.concurrency ?? 1,
    maxQueued: options?.queue?.maxQueued ?? 10,
    onError: (error) => app.log.error({ err: error }, "Background run failed")
  });

  if (application) {
    app.decorate("application", application);
    // A settings version stored meanwhile (CLI, dashboard) applies to this request's work (ADR-048).
    // If it cannot be built, reads keep working on the previous one and new runs report the error.
    app.addHook("onRequest", async (request) => {
      await application.refresh().catch((error: unknown) => {
        request.log.warn({ err: error }, "Active settings version could not be applied");
      });
    });
  }
  // Runs in progress finish before the application (and its store) is disposed.
  app.addHook("onClose", async () => {
    await queue.close();
    await application?.dispose();
  });

  registerErrorHandler(app);
  // Before anything else answers: a foreign Host is refused even with a valid key (ADR-047).
  const access = application?.access;
  // The tracker's pixel answers on any host (it is meant to be public); everything else does not.
  if (application) {
    registerTracker(app, { application, allowedHosts: options?.allowedHosts ?? [] });
  }
  registerHostAllowlist(
    app,
    options?.allowedHosts ?? [],
    access && {
      learnedHosts: () => access.allowedHosts(),
      unclaimed: () => !access.status().claimed,
      servedDuringSetup
    },
    application ? (request) => isTrackerRequest(request.url) : undefined
  );
  registerSecurityHeaders(app);
  await registerCors(app, options?.corsOrigins);

  await app.register(swagger, {
    openapi: {
      info: {
        title: "OpenBlogAgent API",
        description: "Start, inspect, resume and approve article runs; curate the topic backlog.",
        version: version.version
      },
      components: { securitySchemes: { apiKey: { type: "http", scheme: "bearer" } } },
      security: [{ apiKey: [] }]
    }
  });

  registerHealthRoute(app);
  registerVersionRoute(app, version);
  if (access) {
    registerAccessRoutes(app, {
      access,
      apiKey: options?.apiKey,
      onSetupCode: options?.onSetupCode ?? (() => undefined)
    });
  }

  if (application) {
    // Encapsulated so the API key guard covers the run routes only, not /health or /version.
    await app.register(async (scope) =>
      registerRunRoutes(scope, { application, queue, apiKey: options?.apiKey })
    );
    await app.register(async (scope) =>
      registerTopicRoutes(scope, { application, apiKey: options?.apiKey })
    );
    await app.register(async (scope) =>
      registerSecretRoutes(scope, { application, apiKey: options?.apiKey })
    );
    await app.register(async (scope) =>
      registerProfileRoutes(scope, { application, apiKey: options?.apiKey })
    );
    await app.register(async (scope) =>
      registerSiteRoutes(scope, { application, apiKey: options?.apiKey })
    );
    await app.register(async (scope) =>
      registerSettingsRoutes(scope, { application, apiKey: options?.apiKey })
    );
    await app.register(async (scope) =>
      registerStatsRoutes(scope, { application, apiKey: options?.apiKey })
    );
    await app.register(async (scope) =>
      registerSetupRoutes(scope, {
        application,
        apiKey: options?.apiKey,
        ...(options?.fetchPrices ? { fetchPrices: options.fetchPrices } : {})
      })
    );
  }

  app.get("/openapi.json", { schema: { hide: true } }, async () => app.swagger());

  const dashboardRoot =
    options?.dashboardRoot === false ? undefined : (options?.dashboardRoot ?? locateDashboard());
  if (dashboardRoot) {
    const count = registerDashboard(app, dashboardRoot);
    logger.debug("Dashboard served", { files: count });
  }

  logger.debug("Server instance created");

  return app;
};
