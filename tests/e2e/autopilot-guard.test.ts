import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApplication, type Application } from "../../packages/app/src";
import { detectAnomaly } from "../../packages/app/src/autopilot-guard";
import { loadEnv } from "../../packages/config/src";
import type { RunNotification } from "../../packages/notify/src";
import { ProviderError } from "../../packages/providers/src";
import { fakeFetcher, fakeProvider, type FakeProviderOptions } from "../mocks/autopilot-fakes";
import { stubWordPress, WORDPRESS_ENDPOINT } from "../mocks/fake-wordpress";

const HOUR = 3_600_000;
const fixtureDir = path.resolve(__dirname, "../fixtures/research");

describe("autopilot self-protection (ADR-059)", () => {
  let dir: string;
  let apps: Application[];
  let now: number;
  let sent: RunNotification[];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-guard-"));
    apps = [];
    sent = [];
    now = Date.parse("2026-12-07T10:00:00Z");
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await Promise.all(apps.map((app) => app.dispose()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const open = async (
    extra: Record<string, string>,
    provider: FakeProviderOptions = {},
    page?: Parameters<typeof fakeFetcher>[0]
  ) => {
    const app = await createApplication(
      loadEnv({
        OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
        OPENBLOG_MEMORY_DB_PATH: path.join(dir, "memory.db"),
        OPENBLOG_LOG_LEVEL: "fatal",
        OPENBLOG_TAXONOMY_CATEGORIES: "News",
        OPENBLOG_RESEARCH_SOURCES_FILE: path.join(fixtureDir, "sources.yaml"),
        OPENBLOG_EMBEDDINGS_PROVIDER: "none",
        OPENBLOG_QUALITY_MIN_WORDS: "1",
        OPENBLOG_QUALITY_MIN_H2: "0",
        OPENBLOG_QUALITY_MIN_OUTLINE_COVERAGE: "0",
        OPENBLOG_QUALITY_MIN_EDIT_RATIO: "0.0001",
        OPENBLOG_QUALITY_MAX_EDIT_RATIO: "10000",
        OPENBLOG_QUALITY_MAX_ATTEMPTS: "0",
        OPENBLOG_PUBLICATION_POLICY: "publish_if_gate_passes",
        OPENBLOG_AUTOPILOT: "true",
        OPENBLOG_TIMEZONE: "UTC",
        ...extra
      }),
      {
        fetcher: fakeFetcher(page),
        llm: fakeProvider(provider) as never,
        clock: () => new Date(now),
        notifier: { notify: async (notification) => void sent.push(notification) },
        autopilotGuard: { verifyDelaysMs: [0] }
      }
    );
    apps.push(app);
    return app;
  };

  const db = () => new Database(path.join(dir, "memory.db"));
  const rows = (sql: string): Array<Record<string, unknown>> => {
    const handle = db();
    try {
      return handle.prepare(sql).all() as Array<Record<string, unknown>>;
    } finally {
      handle.close();
    }
  };

  const tick = async (app: Application) => {
    try {
      return await app.scheduler!.runOnce({ collect: true });
    } catch (error) {
      return { status: "failed" as const, error };
    }
  };

  const attention = () =>
    sent.filter((notification) => notification.event === "autopilot_attention");

  it("pauses at the monthly cap, tells the user once, and resumes on the 1st", async () => {
    now = Date.parse("2026-12-30T10:00:00Z");
    const app = await open({ OPENBLOG_MAX_COST_PER_MONTH: "1" });
    // $2 already spent this month.
    const handle = db();
    const spent = "2026-12-15T10:00:00.000Z";
    handle
      .prepare(
        `INSERT INTO workflows (id, name, topic, topic_normalized, status, metadata_json, started_at, created_at, updated_at)
         VALUES ('old', 'w', 'old', 'old', 'published', '{}', ?, ?, ?)`
      )
      .run(spent, spent, spent);
    handle
      .prepare(
        `INSERT INTO workflow_steps (id, workflow_id, step, status, attempt, started_at, completed_at, cost_usd)
         VALUES ('s', 'old', 'writer', 'succeeded', 1, ?, ?, 2)`
      )
      .run(spent, spent);
    handle.close();

    for (let call = 0; call < 3; call += 1) {
      expect(await tick(app)).toMatchObject({
        status: "limit_reached",
        reason: "max_cost_per_month"
      });
      now += 6 * HOUR;
    }
    expect(attention()).toHaveLength(1);
    expect(attention()[0]!.errorCode).toBe("max_cost_per_month");
    expect(sent.filter((notification) => notification.event === "schedule_limit_reached")).toEqual(
      []
    );

    now = Date.parse("2027-01-01T00:30:00Z");
    expect(await tick(app)).toMatchObject({ status: "ran", runStatus: "published" });
  });

  it("pauses on a revoked key, notifies once, and resumes when the key works again", async () => {
    let revoked = true;
    const app = await open(
      {},
      {
        down: () =>
          revoked &&
          new ProviderError({
            kind: "auth",
            message: "Invalid API key",
            provider: "fake",
            retryable: false,
            status: 401
          })
      }
    );

    expect((await tick(app)).status).toBe("failed");
    expect(app.scheduler!.status().autopilot!.pause).toMatchObject({
      reason: "provider_auth",
      needsUser: true,
      notified: true
    });
    now += HOUR / 2;
    expect(await tick(app)).toMatchObject({ status: "limit_reached", reason: "autopilot_paused" });
    expect(app.scheduler!.status().autopilot!.pause!.lastProbeError).toContain("Invalid API key");
    expect(attention()).toHaveLength(1);

    revoked = false;
    now += HOUR;
    await tick(app);
    expect(app.scheduler!.status().autopilot!.pause).toBeNull();
    // The stopped run is resumed and published, then the next article starts as usual.
    expect(rows("SELECT DISTINCT status FROM workflows")).toEqual([{ status: "published" }]);
    expect(attention()).toHaveLength(1);
  });

  it("pauses on a provider outage without bothering the user, and resumes by itself", async () => {
    let down = true;
    const app = await open(
      {},
      {
        down: () =>
          down &&
          new ProviderError({
            kind: "server",
            message: "Service unavailable",
            provider: "fake",
            retryable: true,
            status: 503
          })
      }
    );

    await tick(app);
    expect(app.scheduler!.status().autopilot!.pause).toMatchObject({
      reason: "provider_unavailable",
      needsUser: false
    });
    now += HOUR / 2;
    expect(await tick(app)).toMatchObject({ reason: "autopilot_paused" });

    down = false;
    now += HOUR;
    await tick(app);
    expect(app.scheduler!.status().autopilot!.pause).toBeNull();
    // The stopped run is resumed and published, then the next article starts as usual.
    expect(rows("SELECT DISTINCT status FROM workflows")).toEqual([{ status: "published" }]);
    expect(attention()).toEqual([]);
  });

  it("pauses after consecutive failed runs until the probe succeeds", async () => {
    let down = true;
    const app = await open({ OPENBLOG_AUTOPILOT_PAUSE_AFTER_FAILURES: "2" }, { down: () => down });

    await tick(app); // failure 1, resume in 1 h
    now += HOUR + 60_000;
    await tick(app); // resume fails: failure 2, pause
    expect(app.scheduler!.status().autopilot!.pause).toMatchObject({
      reason: "consecutive_failures"
    });
    now += 4 * HOUR;
    expect(await tick(app)).toMatchObject({ reason: "autopilot_paused" });
    expect(rows("SELECT status FROM workflows")).toEqual([{ status: "failed" }]);

    down = false;
    now += HOUR;
    await tick(app);
    expect(app.scheduler!.status().autopilot!.pause).toBeNull();
    // The stopped run is resumed and published, then the next article starts as usual.
    expect(rows("SELECT DISTINCT status FROM workflows")).toEqual([{ status: "published" }]);
  });

  describe("with WordPress", () => {
    const wordpress = {
      OPENBLOG_DEFAULT_PUBLISHER: "wordpress",
      OPENBLOG_WORDPRESS_ENDPOINT: WORDPRESS_ENDPOINT,
      OPENBLOG_WORDPRESS_USERNAME: "editor",
      OPENBLOG_WORDPRESS_APPLICATION_PASSWORD: "app password"
    };

    it("sets a post whose page does not answer back to draft and marks the run", async () => {
      const blog = stubWordPress();
      const app = await open(wordpress, {}, (url) =>
        url.startsWith("https://blog.test/") ? { status: 404, body: "Not found" } : undefined
      );

      const outcome = await tick(app);

      expect(outcome).toMatchObject({ status: "ran" });
      expect(blog.posts).toHaveLength(1);
      expect(blog.posts[0]!.status).toBe("draft");
      const [run] = rows("SELECT id, status, error_code FROM workflows");
      expect(run).toMatchObject({
        status: "awaiting_approval",
        error_code: "post_publish_check_failed"
      });
      const details = await app.getRun(run!.id as string);
      expect(details!.decisions).toMatchObject([
        { action: "unpublish", actor: "autopilot", note: expect.stringContaining("answered 404") }
      ]);
      expect(app.scheduler!.status().autopilot!.reverted).toHaveLength(1);
      // It can be approved again by a person: the post goes live once more.
      await app.workflow.approve(run!.id as string, { approvedBy: "ana" });
      expect(blog.posts[0]!.status).toBe("publish");
    });

    it("keeps a post whose page answers with its title", async () => {
      const blog = stubWordPress();
      const app = await open(wordpress, {}, (url) =>
        url.startsWith("https://blog.test/")
          ? { status: 200, body: "<html><h1>Title number 1</h1></html>" }
          : undefined
      );

      expect(await tick(app)).toMatchObject({ status: "ran", runStatus: "published" });
      expect(blog.posts[0]!.status).toBe("publish");
      expect(app.scheduler!.status().autopilot!.reverted).toEqual([]);
    });

    it("pauses when the blog refuses the credentials and notifies once", async () => {
      stubWordPress({ failWrites: [401] });
      const app = await open(wordpress);

      await tick(app);

      expect(app.scheduler!.status().autopilot!.pause).toMatchObject({
        reason: "publisher_refused",
        needsUser: true
      });
      expect(attention()).toHaveLength(1);
      // The blog answers again (the read-only probe passes): resumed without a new message.
      now += HOUR / 2;
      await tick(app);
      expect(app.scheduler!.status().autopilot!.pause).toBeNull();
      expect(attention()).toHaveLength(1);
    });
  });

  it("sends no routine run notifications while unattended", async () => {
    const app = await open({ OPENBLOG_QUALITY_MIN_WORDS: "50" }, { long: () => false });

    await tick(app);

    expect(rows("SELECT DISTINCT status FROM workflows")).toEqual([{ status: "discarded" }]);
    expect(sent).toEqual([]);
  });
});

describe("anomaly detection (ADR-059)", () => {
  const base = {
    status: "published",
    costUsd: 0.1,
    recentCosts: [0.1, 0.12, 0.08],
    consecutiveFailures: 0,
    pauseAfterFailures: 3
  };

  it("finds nothing in a normal run", () => {
    expect(detectAnomaly(base)).toBeNull();
  });

  it("flags a cost over twice the moving average, once there are enough samples", () => {
    expect(detectAnomaly({ ...base, costUsd: 0.25 })).toMatchObject({ reason: "cost_spike" });
    expect(detectAnomaly({ ...base, costUsd: 0.19 })).toBeNull();
    expect(detectAnomaly({ ...base, costUsd: 5, recentCosts: [0.1, 0.1] })).toBeNull();
  });

  it("counts consecutive failures up to the limit", () => {
    const failed = { ...base, status: "failed", costUsd: 0 };
    expect(detectAnomaly({ ...failed, consecutiveFailures: 1 })).toBeNull();
    expect(detectAnomaly({ ...failed, consecutiveFailures: 2 })).toMatchObject({
      reason: "consecutive_failures",
      needsUser: false
    });
  });

  it("finds a provider error behind the step that wrapped it", () => {
    const cause = new ProviderError({
      kind: "auth",
      message: "bad key",
      provider: "fake",
      retryable: false
    });
    const error = new Error("writer step failed: bad key", { cause });
    expect(detectAnomaly({ ...base, status: "failed", error })).toMatchObject({
      reason: "provider_auth",
      needsUser: true
    });
  });

  it("flags a publisher that refuses the credentials", () => {
    expect(
      detectAnomaly({
        ...base,
        status: "failed",
        failure: { step: "publisher", code: "forbidden", message: "403" }
      })
    ).toMatchObject({ reason: "publisher_refused", needsUser: true });
  });
});
