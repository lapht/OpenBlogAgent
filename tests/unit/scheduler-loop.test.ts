import { describe, expect, it, vi } from "vitest";

import { startSchedulerLoop } from "../../apps/server/src/scheduler-loop";

function fakeApplication(settings: Record<string, unknown>) {
  const runOnce = vi.fn(async () => ({ status: "nothing_to_do" as const, recovered: [] }));
  const application = {
    refresh: vi.fn(async () => undefined),
    get config() {
      return {
        OPENBLOG_SCHEDULER_ENABLED: false,
        OPENBLOG_SCHEDULE_INTERVAL_MINUTES: 60,
        OPENBLOG_RESEARCH_SOURCES_FILE: undefined,
        ...settings
      };
    },
    scheduler: { runOnce }
  };
  return { application, runOnce };
}

const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });

describe("scheduler inside the server", () => {
  it("waits while the settings keep it off, and starts when they turn it on", async () => {
    const settings: Record<string, unknown> = {};
    const { application, runOnce } = fakeApplication(settings);
    const log = logger();
    let clock = 0;
    const loop = startSchedulerLoop(application as never, log as never, {
      tickMs: 1e9,
      now: () => clock
    });
    await loop.tick();
    expect(runOnce).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(expect.stringContaining("Scheduler waiting"));

    // A stored settings version turns it on: no restart.
    settings.OPENBLOG_SCHEDULER_ENABLED = true;
    await loop.tick();
    expect(runOnce).toHaveBeenCalledTimes(1);
    expect(runOnce).toHaveBeenCalledWith({ collect: false });

    // Not again before the interval, then again after it.
    clock += 30 * 60_000;
    await loop.tick();
    expect(runOnce).toHaveBeenCalledTimes(1);
    clock += 31 * 60_000;
    await loop.tick();
    expect(runOnce).toHaveBeenCalledTimes(2);
    expect(application.refresh).toHaveBeenCalled();
    loop.stop();
  });

  it("collects when sources are configured, and logs a failed call without stopping", async () => {
    const { application, runOnce } = fakeApplication({
      OPENBLOG_SCHEDULER_ENABLED: true,
      OPENBLOG_SCHEDULE_INTERVAL_MINUTES: 5,
      OPENBLOG_RESEARCH_SOURCES_FILE: "/sources.yaml"
    });
    runOnce.mockRejectedValueOnce(new Error("provider down"));
    const log = logger();
    let clock = 0;
    const loop = startSchedulerLoop(application as never, log as never, {
      tickMs: 1e9,
      now: () => clock
    });
    await loop.tick();
    expect(runOnce).toHaveBeenCalledWith({ collect: true });
    expect(log.error).toHaveBeenCalledWith("Scheduler call failed", { error: "provider down" });
    clock += 5 * 60_000;
    await loop.tick();
    expect(runOnce).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  it("never overlaps two calls", async () => {
    const { application, runOnce } = fakeApplication({
      OPENBLOG_SCHEDULER_ENABLED: true,
      OPENBLOG_SCHEDULE_INTERVAL_MINUTES: 5
    });
    let release: () => void = () => undefined;
    runOnce.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ status: "nothing_to_do", recovered: [] });
        })
    );
    let clock = 0;
    const loop = startSchedulerLoop(application as never, logger() as never, {
      tickMs: 1e9,
      now: () => clock
    });
    const first = loop.tick();
    clock += 10 * 60_000;
    const second = loop.tick();
    release();
    await Promise.all([first, second]);
    expect(runOnce).toHaveBeenCalledTimes(1);
    loop.stop();
  });
});
