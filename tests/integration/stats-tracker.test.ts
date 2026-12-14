import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildServer } from "../../apps/server/src/app";
import { createApplication, type Application } from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";
import { fakeProvider } from "../mocks/autopilot-fakes";

const KEY = "stats-key";
const BROWSER = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131 Safari/537.36";

describe("anonymous tracker (ADR-068)", () => {
  let dir: string;
  let application: Application;
  let server: Awaited<ReturnType<typeof buildServer>>;
  let workflowId: string;
  let now: number;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-tracker-"));
    now = Date.parse("2026-12-10T12:00:00Z");
    application = await createApplication(
      loadEnv({
        OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
        OPENBLOG_MEMORY_DB_PATH: path.join(dir, "memory.db"),
        OPENBLOG_LOG_LEVEL: "fatal",
        OPENBLOG_TAXONOMY_CATEGORIES: "News",
        OPENBLOG_EMBEDDINGS_PROVIDER: "none",
        OPENBLOG_QUALITY_MIN_WORDS: "1",
        OPENBLOG_QUALITY_MIN_H2: "0",
        OPENBLOG_QUALITY_MIN_OUTLINE_COVERAGE: "0",
        OPENBLOG_QUALITY_MIN_EDIT_RATIO: "0.0001",
        OPENBLOG_QUALITY_MAX_EDIT_RATIO: "10000",
        OPENBLOG_QUALITY_MAX_ATTEMPTS: "0",
        OPENBLOG_PUBLICATION_POLICY: "publish_if_gate_passes",
        OPENBLOG_STATS_TRACKER_URL: "https://stats.example.com/"
      }),
      { llm: fakeProvider() as never, clock: () => new Date(now) }
    );
    const result = await application.workflow.run({ topic: "Counting readers" });
    expect(result.status).toBe("published");
    workflowId = result.workflowId!;
    server = await buildServer({ application, apiKey: KEY });
  });

  afterEach(async () => {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const views = () => {
    const db = new Database(path.join(dir, "memory.db"), { readonly: true });
    try {
      return db.prepare("SELECT workflow_id, day, referrer, views FROM page_views").all();
    } finally {
      db.close();
    }
  };

  const pixel = (headers: Record<string, string> = {}, id = workflowId) =>
    server.inject({
      method: "GET",
      url: `/t/${id}.gif`,
      headers: {
        host: "stats.example.com",
        "user-agent": BROWSER,
        referer: "https://blog.example.com/counting-readers/",
        "x-forwarded-for": "203.0.113.7",
        ...headers
      }
    });

  it("puts the pixel at the end of the published article", () => {
    const [file] = fs.readdirSync(path.join(dir, "out")).filter((name) => name.endsWith(".md"));
    const text = fs.readFileSync(path.join(dir, "out", file!), "utf8");
    expect(text.trimEnd().endsWith(`![](https://stats.example.com/t/${workflowId}.gif)`)).toBe(
      true
    );
  });

  it("answers a cookieless GIF on any host and counts a reader once", async () => {
    // As WordPress or Ghost would have recorded it: the post's public address.
    const db = new Database(path.join(dir, "memory.db"));
    db.prepare("UPDATE articles SET publish_remote_url = ?").run(
      "https://blog.example.com/counting-readers/"
    );
    db.close();
    const response = await pixel();

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("image/gif");
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(response.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(response.rawPayload.subarray(0, 6).toString()).toBe("GIF89a");
    // The same reader again: not counted twice.
    await pixel();
    // Another reader, from somewhere else.
    await pixel({ "x-forwarded-for": "198.51.100.2", referer: "https://news.example.org/" });
    expect(views()).toEqual([
      { workflow_id: workflowId, day: "2026-12-10", referrer: "blog", views: 1 },
      { workflow_id: workflowId, day: "2026-12-10", referrer: "elsewhere", views: 1 }
    ]);
    // Only counts are stored: no address, agent or time of day anywhere.
    const dump = JSON.stringify(views());
    expect(dump).not.toContain("203.0.113.7");
    expect(dump).not.toContain("Mozilla");
  });

  it("does not count bots, prefetches, unknown articles or floods", async () => {
    await pixel({ "user-agent": "Googlebot/2.1 (+http://www.google.com/bot.html)" });
    await pixel({ "user-agent": "" });
    await pixel({ "sec-purpose": "prefetch" });
    const unknown = await pixel({}, "11111111-2222-4333-8444-555555555555");
    expect(unknown.statusCode).toBe(200);
    expect(views()).toEqual([]);

    // One address hammering: at most 60 requests a minute are even looked at.
    for (let index = 0; index < 70; index += 1) {
      await pixel({ "user-agent": `${BROWSER} ${index % 2}`, "x-forwarded-for": "192.0.2.9" });
    }
    expect(views()).toEqual([
      { workflow_id: workflowId, day: "2026-12-10", referrer: "blog", views: 2 }
    ]);
  });

  it("serves nothing but the pixel on the tracker's public host", async () => {
    const stats = await server.inject({
      method: "GET",
      url: "/stats",
      headers: { host: "stats.example.com", authorization: `Bearer ${KEY}` }
    });
    expect(stats.statusCode).toBe(404);
    for (const url of ["/", "/runs", "/health", "/openapi.json", "/setup/status"]) {
      const response = await server.inject({
        method: "GET",
        url,
        headers: { host: "stats.example.com" }
      });
      expect(response.statusCode, url).toBe(404);
    }
    // On the dashboard's own host the API works as before.
    const local = await server.inject({
      method: "GET",
      url: "/stats",
      headers: { host: "127.0.0.1:3000", authorization: `Bearer ${KEY}` }
    });
    expect(local.statusCode).toBe(200);
    expect(local.json()).toMatchObject({
      tracker: { enabled: true, pixelBase: "https://stats.example.com/t/" },
      searchConsole: { enabled: false }
    });
  });
});
