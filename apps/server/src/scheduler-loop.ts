import type { Application } from "@openblog/app";
import type { ILogger } from "@openblog/logger";

export interface SchedulerLoopOptions {
  /** How often the loop wakes up to check the settings (tests use less). Default one minute. */
  tickMs?: number;
  now?: () => number;
}

export interface SchedulerLoop {
  /** Runs one check now (tests); resolves when a call it started has finished. */
  tick(): Promise<void>;
  stop(): void;
}

/**
 * The scheduler inside the server (ADR-055): no cron and no second container. Every tick it reads
 * the active settings, so turning `OPENBLOG_SCHEDULER_ENABLED` on or changing the interval needs no
 * restart. A call is `schedule run-once` (with collection when sources are configured); its lock
 * still keeps a separate `run-once` (cron, the Compose service) from running at the same time.
 */
export function startSchedulerLoop(
  application: Application,
  logger: ILogger,
  options: SchedulerLoopOptions = {}
): SchedulerLoop {
  const now = options.now ?? Date.now;
  let lastStarted: number | undefined;
  let running: Promise<void> | undefined;
  let state: "waiting" | "enabled" | undefined;

  const announce = (next: "waiting" | "enabled", minutes: number): void => {
    if (state === next) return;
    state = next;
    if (next === "waiting") {
      logger.info(
        "Scheduler waiting: OPENBLOG_SCHEDULER_ENABLED is off (the setup wizard turns it on)"
      );
    } else {
      logger.info("Scheduler enabled", { intervalMinutes: minutes });
    }
  };

  const tick = async (): Promise<void> => {
    if (running) return running;
    await application.refresh();
    const config = application.config;
    const minutes = config.OPENBLOG_SCHEDULE_INTERVAL_MINUTES;
    if (!config.OPENBLOG_SCHEDULER_ENABLED || !application.scheduler) {
      announce("waiting", minutes);
      return;
    }
    announce("enabled", minutes);
    if (lastStarted !== undefined && now() - lastStarted < minutes * 60_000) return;
    lastStarted = now();
    const scheduler = application.scheduler;
    running = (async () => {
      try {
        const outcome = await scheduler.runOnce({
          collect: Boolean(config.OPENBLOG_RESEARCH_SOURCES_FILE)
        });
        logger.info("Scheduler call finished", {
          outcome: outcome.status,
          ...(outcome.status === "ran"
            ? { workflowId: outcome.result.workflowId, runStatus: outcome.result.status }
            : {}),
          ...(outcome.status === "limit_reached" ? { reason: outcome.reason } : {})
        });
      } catch (error) {
        logger.error("Scheduler call failed", {
          error: error instanceof Error ? error.message : String(error)
        });
      } finally {
        running = undefined;
      }
    })();
    return running;
  };

  const timer = setInterval(() => void tick(), options.tickMs ?? 60_000);
  timer.unref();
  void tick();
  return {
    tick,
    stop: () => clearInterval(timer)
  };
}
