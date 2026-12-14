import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApplication, type Application } from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";
import { fakeFetcher, fakeProvider } from "../mocks/autopilot-fakes";

const HOUR = 3_600_000;
const fixtureDir = path.resolve(__dirname, "../fixtures/research");

describe("autopilot (ADR-058)", () => {
  let dir: string;
  let apps: Application[];
  let now: number;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-autopilot-"));
    apps = [];
    // Monday 7 December 2026, 00:00 UTC.
    now = Date.parse("2026-12-07T00:00:00Z");
  });

  afterEach(async () => {
    await Promise.all(apps.map((app) => app.dispose()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const clock = () => new Date(now);

  const open = async (extra: Record<string, string>, provider: ReturnType<typeof fakeProvider>) => {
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
        ...extra
      }),
      { fetcher: fakeFetcher(), llm: provider as never, clock }
    );
    apps.push(app);
    return app;
  };

  const rows = (sql: string): Array<Record<string, unknown>> => {
    const db = new Database(path.join(dir, "memory.db"), { readonly: true });
    try {
      return db.prepare(sql).all() as Array<Record<string, unknown>>;
    } finally {
      db.close();
    }
  };

  /** One scheduler call as the server makes it: collect first, never throw. */
  const tick = async (app: Application) => {
    try {
      return await app.scheduler!.runOnce({ collect: true });
    } catch (error) {
      return { status: "failed" as const, error };
    }
  };

  it("publishes the weekly number of articles over a simulated week with nobody acting", async () => {
    const app = await open(
      {
        OPENBLOG_POSTS_PER_WEEK: "3",
        OPENBLOG_PUBLISH_DAYS: "mon,wed,fri",
        OPENBLOG_PUBLISH_TIME: "09:00",
        OPENBLOG_TIMEZONE: "Europe/Rome",
        // Without the calendar (ADR-067): runs start on the rhythm and publish when they finish.
        OPENBLOG_CALENDAR_BUFFER: "0"
      },
      fakeProvider()
    );

    for (let hour = 0; hour < 7 * 24; hour += 1) {
      await tick(app);
      now += HOUR;
    }

    const runs = rows("SELECT status, created_at FROM workflows ORDER BY created_at");
    expect(runs.map((run) => run.status)).toEqual(["published", "published", "published"]);
    // Every candidate that started a run was chosen by the autopilot, nobody else.
    expect(rows("SELECT DISTINCT decided_by FROM topic_candidates WHERE status = 'used'")).toEqual([
      { decided_by: "autopilot" }
    ]);
    expect(fs.readdirSync(path.join(dir, "out"))).toHaveLength(3);
  }, 60_000);

  it("revises an article that fails the checks and publishes the fixed version", async () => {
    // The first version is too short; the revision is long enough.
    const provider = fakeProvider({ long: (call) => call > 1 });
    const app = await open({ OPENBLOG_QUALITY_MIN_WORDS: "50" }, provider);

    const outcome = await tick(app);

    expect(outcome).toMatchObject({ status: "ran", runStatus: "published" });
    const [run] = rows("SELECT id, status FROM workflows");
    expect(run!.status).toBe("published");
    const details = await app.getRun(run!.id as string);
    expect(details!.decisions).toMatchObject([
      { action: "revise", actor: "autopilot", note: expect.stringContaining("automatic checks") }
    ]);
  });

  it("discards an article that keeps failing, publishes nothing and takes the next candidate", async () => {
    const provider = fakeProvider({ long: () => false });
    const app = await open(
      { OPENBLOG_QUALITY_MIN_WORDS: "50", OPENBLOG_AUTOPILOT_MAX_REVISIONS: "2" },
      provider
    );

    const outcome = await tick(app);

    // Three candidates tried in the call, each revised twice, then discarded.
    expect(outcome).toMatchObject({ status: "ran", runStatus: "discarded" });
    const runs = rows("SELECT id, status FROM workflows ORDER BY created_at");
    expect(runs.map((run) => run.status)).toEqual(["discarded", "discarded", "discarded"]);
    expect(provider.calls.editor).toBe(9);
    expect(
      fs.existsSync(path.join(dir, "out")) ? fs.readdirSync(path.join(dir, "out")) : []
    ).toEqual([]);
    const details = await app.getRun(runs[0]!.id as string);
    expect(details!.decisions.map((decision) => [decision.action, decision.actor])).toEqual([
      ["revise", "autopilot"],
      ["revise", "autopilot"],
      ["discard", "autopilot"]
    ]);
    expect(details!.errorMessage).toContain("2 automatic revisions");
    // The candidates are dropped with the reason and never picked again.
    const dropped = rows(
      "SELECT decided_by, decision_note FROM topic_candidates WHERE workflow_id IS NOT NULL"
    );
    expect(dropped).toHaveLength(3);
    expect(dropped.every((row) => row.decided_by === "autopilot")).toBe(true);
    expect(rows("SELECT status FROM topic_candidates WHERE workflow_id IS NOT NULL")).toEqual(
      Array(3).fill({ status: "dropped" })
    );
    // A discarded run cannot be resumed or approved.
    await expect(app.workflow.resume(runs[0]!.id as string)).rejects.toMatchObject({
      code: "already_discarded"
    });
  });

  it("resumes a run stopped by a provider outage once the outage ends", async () => {
    let down = true;
    const app = await open({}, fakeProvider({ down: () => down }));

    expect((await tick(app)).status).toBe("failed");
    const [run] = rows("SELECT id, status FROM workflows");
    expect(run!.status).toBe("failed");

    // Before the backoff: no resume, and no new candidate burnt on the outage.
    now += 30 * 60_000;
    expect(await tick(app)).toMatchObject({ status: "limit_reached", reason: "waiting_for_retry" });
    expect(rows("SELECT id FROM workflows")).toHaveLength(1);

    down = false;
    now += 31 * 60_000;
    const outcome = await tick(app);

    expect(rows(`SELECT status FROM workflows WHERE id = '${run!.id as string}'`)).toEqual([
      { status: "published" }
    ]);
    expect(outcome.status === "ran" || outcome.status === "nothing_to_do").toBe(true);
    const details = await app.getRun(run!.id as string);
    expect(details!.decisions).toMatchObject([{ action: "resume", actor: "autopilot" }]);
  });

  it("discards a run that still fails after three automatic resumes", async () => {
    // A failure the self-protection does not pause for (ADR-059), so the resumes go on.
    const app = await open(
      { OPENBLOG_AUTOPILOT_PAUSE_AFTER_FAILURES: "20" },
      fakeProvider({ down: () => true })
    );

    await tick(app);
    // Backoff: 1 h, 2 h, 4 h.
    for (const wait of [1, 2, 4]) {
      now += wait * HOUR + 60_000;
      await tick(app);
    }

    const [run] = rows("SELECT id, status, error_message FROM workflows ORDER BY created_at");
    expect(run).toMatchObject({ status: "discarded" });
    expect(run!.error_message).toContain("3 automatic resumes");
    const details = await app.getRun(run!.id as string);
    expect(details!.decisions.map((decision) => decision.action)).toEqual([
      "resume",
      "resume",
      "resume",
      "discard"
    ]);
  });

  it("changes nothing with the autopilot off: no candidate is chosen, drafts wait", async () => {
    const app = await open(
      { OPENBLOG_AUTOPILOT: "false", OPENBLOG_PUBLICATION_POLICY: "draft" },
      fakeProvider()
    );

    expect(await tick(app)).toMatchObject({ status: "nothing_to_do" });
    expect(rows("SELECT id FROM workflows")).toEqual([]);
    expect(rows("SELECT COUNT(*) AS n FROM autopilot_runs")).toEqual([{ n: 0 }]);
  });
});
