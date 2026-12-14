import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApplication, slotsBetween, type Application } from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";
import { fakeFetcher, fakeProvider, type FakeProviderOptions } from "../mocks/autopilot-fakes";
import { stubWordPress, WORDPRESS_ENDPOINT } from "../mocks/fake-wordpress";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const fixtureDir = path.resolve(__dirname, "../fixtures/research");

/** A feed with enough distinct entries (no shared title word) for a month of articles. */
const FEED = `<?xml version="1.0"?><rss version="2.0"><channel><title>Many</title>${Array.from(
  { length: 40 },
  (_, index) =>
    `<item><title>Lorem${index} ipsum${index} dolor${index}</title><link>https://example.com/posts/topic-${index + 1}</link><pubDate>Mon, 07 Dec 2026 06:00:00 GMT</pubDate></item>`
).join("")}</channel></rss>`;

const RHYTHM = {
  OPENBLOG_POSTS_PER_WEEK: "3",
  OPENBLOG_PUBLISH_DAYS: "mon,wed,fri",
  OPENBLOG_PUBLISH_TIME: "09:00",
  OPENBLOG_TIMEZONE: "Europe/Rome"
};

describe("publishing calendar (ADR-067)", () => {
  let dir: string;
  let apps: Application[];
  let now: number;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-calendar-"));
    apps = [];
    // Monday 7 December 2026, 00:00 UTC.
    now = Date.parse("2026-12-07T00:00:00Z");
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await Promise.all(apps.map((app) => app.dispose()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const settings = (extra: Record<string, string>) =>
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
      ...RHYTHM,
      ...extra
    });

  const open = async (
    extra: Record<string, string> = {},
    provider: FakeProviderOptions = {},
    page?: Parameters<typeof fakeFetcher>[0]
  ) => {
    const app = await createApplication(settings(extra), {
      fetcher: fakeFetcher(page),
      llm: fakeProvider(provider) as never,
      clock: () => new Date(now),
      autopilotGuard: { verifyDelaysMs: [0] }
    });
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
  const run = (sql: string, ...params: unknown[]) => {
    const db = new Database(path.join(dir, "memory.db"));
    try {
      db.prepare(sql).run(...params);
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

  const hours = async (app: Application, count: number) => {
    for (let hour = 0; hour < count; hour += 1) {
      await tick(app);
      now += HOUR;
    }
  };

  it("publishes on the configured slots over a simulated month, keeping the buffer full", async () => {
    const app = await open({}, {}, (url) =>
      url === "https://example.com/feed.xml" ? { status: 200, body: FEED } : undefined
    );
    const start = new Date(now);

    await hours(app, 30 * 24);

    const expected = slotsBetween(settings({}), start, new Date(now)).map((slot) =>
      slot.toISOString()
    );
    // Monday, Wednesday and Friday at 09:00 in Rome (08:00 UTC in winter).
    expect(expected).toHaveLength(13);
    expect(expected.every((slot) => slot.endsWith("T08:00:00.000Z"))).toBe(true);
    const published = rows(
      "SELECT slot_at, updated_at FROM calendar_entries WHERE status = 'published' ORDER BY slot_at"
    );
    expect(published.map((entry) => entry.slot_at)).toEqual(expected);
    // Markdown cannot schedule: each file is written in the hour of its slot, not before.
    for (const entry of published) {
      const late = Date.parse(entry.updated_at as string) - Date.parse(entry.slot_at as string);
      expect(late).toBeGreaterThanOrEqual(0);
      expect(late).toBeLessThan(HOUR);
    }
    const files = fs.readdirSync(path.join(dir, "out")).filter((name) => name.endsWith(".md"));
    expect(files).toHaveLength(13);
    const dates = files
      .map((name) => /^date: (.+)$/m.exec(fs.readFileSync(path.join(dir, "out", name), "utf8"))![1])
      .sort();
    expect(dates).toEqual(expected);
    // The buffer stays full: two verified articles wait for the next slots.
    expect(rows("SELECT status FROM calendar_entries WHERE status = 'ready'")).toHaveLength(2);
    expect(app.scheduler!.calendar()).toMatchObject({
      active: true,
      buffer: { size: 2, ready: 2 }
    });
    // Articles were written ahead, not one per slot: nothing waited for a person.
    expect(rows("SELECT DISTINCT status FROM workflows ORDER BY status")).toEqual([
      { status: "awaiting_approval" },
      { status: "published" }
    ]);
  }, 180_000);

  it("fills a slot during a day-long provider outage when the buffer is full", async () => {
    let down = false;
    const app = await open({}, { down: () => down });

    // Monday: the buffer fills, the 09:00 slot is published.
    await hours(app, 12);
    expect(rows("SELECT status FROM calendar_entries WHERE status = 'published'")).toHaveLength(1);
    expect(app.scheduler!.calendar()!.buffer.ready).toBe(2);

    // The AI service is down from Tuesday noon to Wednesday noon, across Wednesday's slot.
    now = Date.parse("2026-12-08T12:00:00Z");
    down = true;
    await hours(app, 24);
    down = false;

    const published = rows(
      "SELECT slot_at FROM calendar_entries WHERE status = 'published' ORDER BY slot_at"
    );
    expect(published.map((entry) => entry.slot_at)).toEqual([
      "2026-12-07T08:00:00.000Z",
      "2026-12-09T08:00:00.000Z"
    ]);
    // Once the service is back, the buffer refills.
    await hours(app, 6);
    expect(app.scheduler!.calendar()!.buffer.ready).toBe(2);
  }, 60_000);

  it("discards stale news instead of publishing it", async () => {
    const app = await open({ OPENBLOG_CALENDAR_NEWS_MAX_AGE_DAYS: "2" });
    await hours(app, 4);
    const [first] = rows(
      "SELECT workflow_id FROM calendar_entries WHERE status = 'ready' ORDER BY ready_at LIMIT 1"
    );
    // The first ready article is news from four days ago: too old for the 09:00 slot.
    run(
      "UPDATE calendar_entries SET news = 1, news_date = ? WHERE workflow_id = ?",
      new Date(now - 4 * DAY).toISOString(),
      first!.workflow_id
    );

    await hours(app, 8);

    expect(
      rows(
        `SELECT status, detail FROM calendar_entries WHERE workflow_id = '${first!.workflow_id}'`
      )
    ).toEqual([{ status: "discarded", detail: expect.stringContaining("more than 2 days old") }]);
    expect(rows(`SELECT status FROM workflows WHERE id = '${first!.workflow_id}'`)).toEqual([
      { status: "discarded" }
    ]);
    // The slot is still filled, by the next ready article.
    expect(
      rows("SELECT slot_at FROM calendar_entries WHERE status = 'published'").map(
        (entry) => entry.slot_at
      )
    ).toEqual(["2026-12-07T08:00:00.000Z"]);
  }, 60_000);

  it("puts fresh news in the first slot and, when asked, live at once", async () => {
    const app = await open({ OPENBLOG_CALENDAR_NEWS_IMMEDIATE: "true" });
    await hours(app, 2);
    const ready = rows("SELECT workflow_id FROM calendar_entries ORDER BY ready_at");
    expect(ready).toHaveLength(2);
    run(
      "UPDATE calendar_entries SET news = 1, news_date = ? WHERE workflow_id = ?",
      new Date(now).toISOString(),
      ready[1]!.workflow_id
    );

    await tick(app);

    // Published now, using up Monday's slot; the evergreen article waits for Wednesday.
    expect(
      rows("SELECT workflow_id, slot_at, status FROM calendar_entries WHERE status != 'ready'")
    ).toEqual([
      {
        workflow_id: ready[1]!.workflow_id,
        slot_at: "2026-12-07T08:00:00.000Z",
        status: "published"
      }
    ]);
    expect(
      fs.readdirSync(path.join(dir, "out")).filter((name) => name.endsWith(".md"))
    ).toHaveLength(1);
  }, 60_000);

  it("schedules natively on WordPress a day ahead, then checks the post once it is live", async () => {
    const blog = stubWordPress();
    const app = await open(
      {
        OPENBLOG_DEFAULT_PUBLISHER: "wordpress",
        OPENBLOG_WORDPRESS_ENDPOINT: WORDPRESS_ENDPOINT,
        OPENBLOG_WORDPRESS_USERNAME: "editor",
        OPENBLOG_WORDPRESS_APPLICATION_PASSWORD: "app password",
        OPENBLOG_INTERNAL_LINKS_MAX: "0"
      },
      {},
      (url) =>
        url.startsWith("https://blog.test/")
          ? { status: 200, body: "<h1>Title number 1</h1><h1>Title number 2</h1>" }
          : undefined
    );
    // Sunday noon: Monday's 09:00 slot is less than a day away.
    now = Date.parse("2026-12-06T12:00:00Z");

    await hours(app, 2);

    const scheduled = blog.writes().filter((request) => request.body?.status === "future");
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]!.body).toMatchObject({ date_gmt: "2026-12-07T08:00:00" });
    expect(rows("SELECT status, slot_at FROM calendar_entries WHERE status != 'ready'")).toEqual([
      { status: "scheduled", slot_at: "2026-12-07T08:00:00.000Z" }
    ]);
    expect(app.scheduler!.calendar()!.slots[0]).toMatchObject({
      at: "2026-12-07T08:00:00.000Z",
      entry: { status: "scheduled" }
    });

    // After the slot WordPress has put it live; the calendar checks the page and records it.
    now = Date.parse("2026-12-07T09:30:00Z");
    await tick(app);
    expect(rows("SELECT status FROM calendar_entries WHERE slot_at IS NOT NULL")).toEqual([
      { status: "published" }
    ]);
    expect(app.scheduler!.status().autopilot!.reverted).toEqual([]);
  }, 60_000);

  it("is off without a rhythm or with a buffer of 0: runs publish when they finish", async () => {
    const app = await open({
      OPENBLOG_CALENDAR_BUFFER: "0",
      OPENBLOG_POSTS_PER_WEEK: "",
      OPENBLOG_PUBLISH_DAYS: "",
      OPENBLOG_PUBLISH_TIME: ""
    });

    expect(await tick(app)).toMatchObject({ status: "ran", runStatus: "published" });
    expect(app.scheduler!.calendar()!.active).toBe(false);
    expect(rows("SELECT * FROM calendar_entries")).toEqual([]);
  });
});
