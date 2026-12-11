import { createApiKeySource, createApplication, resolveApiKey } from "@openblog/app";
import { allowedHostNames, loadEnv } from "@openblog/config";
import { logger } from "@openblog/logger";
import { OPENBLOG_VERSION } from "@openblog/shared";

import { buildServer } from "./app";
import { startSchedulerLoop } from "./scheduler-loop";

function printSetupCode(code: string): void {
  const line = "=".repeat(64);
  process.stderr.write(
    `\n${line}\n  OpenBlogAgent setup code:  ${code}\n\n` +
      "  Open the dashboard in your browser (http://<this machine>:3000/) and enter this code\n" +
      "  to choose your password. It works once; a new one appears after a restart.\n" +
      `${line}\n\n`
  );
}

const bootstrap = async (): Promise<void> => {
  const env = loadEnv();
  // OPENBLOG_API_KEY wins; else the key in the data directory, generated on the first start.
  const apiKey = resolveApiKey(env);
  if (apiKey.source === "generated") {
    // The only time the key is printed, on stderr and outside the JSON log (ADR-047). The dashboard
    // signs in with a password (ADR-056); the key is for scripts.
    process.stderr.write(
      `\nOpenBlogAgent generated an API key for scripts (stored in ${apiKey.path}, mode 0600):\n\n  ${apiKey.key}\n\n` +
        'Send it as "Authorization: Bearer <key>". Rotate it with `openblog api-key rotate`.\n\n'
    );
  }
  logger.info("API key ready", { source: apiKey.source, path: apiKey.path });

  // The same wiring the CLI uses, so a run over HTTP behaves like one from the command line.
  // With the raw environment, stored runtime settings apply and env variables lock their fields.
  const application = await createApplication(env, { environment: process.env });

  // Runs queued or executing when the previous process died would stay active forever.
  const recovered = await application.recoverStaleRuns();
  logger.info("Recovered stale runs", { count: recovered.length, workflowIds: recovered });

  const app = await buildServer({
    application,
    apiKey: createApiKeySource(apiKey),
    onSetupCode: printSetupCode,
    allowedHosts: allowedHostNames(env),
    corsOrigins: env.OPENBLOG_CORS_ORIGINS?.split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
    queue: { concurrency: env.OPENBLOG_API_CONCURRENCY, maxQueued: env.OPENBLOG_API_QUEUE_SIZE },
    version: {
      name: env.OPENBLOG_APP_NAME,
      version: OPENBLOG_VERSION
    }
  });

  // A server without an owner prints the code that claims it (ADR-056), on stderr, outside the JSON log.
  const setup = application.access?.setupCode();
  if (setup?.fresh) printSetupCode(setup.code);

  // The automatic pipeline runs in this process (ADR-055); it waits until the settings enable it.
  const scheduler = startSchedulerLoop(application, logger);
  app.addHook("onClose", async () => scheduler.stop());

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void app.close().then(() => process.exit(0)));
  }

  await app.listen({
    host: env.OPENBLOG_HOST,
    port: env.OPENBLOG_PORT
  });
};

bootstrap().catch((error: unknown) => {
  // A configuration problem (a missing or wrong secrets key, an invalid setting) stops the start
  // with its message, not a stack trace in the middle of a run.
  process.stderr.write(
    `OpenBlogAgent server did not start: ${error instanceof Error ? error.message : String(error)}\n`
  );
  process.exit(1);
});
