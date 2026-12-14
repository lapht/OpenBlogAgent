import { createVerify, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApplication, type Application } from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";
import type { ContentFetcher } from "../../packages/research/src";
import { createSQLiteMemoryService } from "../../packages/storage/src";
import { fakeFetcher, fakeProvider } from "../mocks/autopilot-fakes";
import { profileReply } from "../mocks/profile-replies";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const fixtureDir = path.resolve(__dirname, "../fixtures/research");

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SERVICE_ACCOUNT = JSON.stringify({
  type: "service_account",
  client_email: "openblog@project.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  token_uri: "https://oauth2.googleapis.com/token"
});

/** A recorded-shape Google: the token endpoint checks the signed assertion, then the rows. */
function fakeGoogle(
  rows: Array<{ keys: string[]; clicks: number; impressions: number; position: number }>
) {
  const calls: Array<{ url: string; body: string }> = [];
  const http = async (url: string, init?: RequestInit) => {
    const body = String(init?.body ?? "");
    calls.push({ url, body });
    if (url === "https://oauth2.googleapis.com/token") {
      const assertion = new URLSearchParams(body).get("assertion")!;
      const [header, claims, signature] = assertion.split(".");
      const verify = createVerify("RSA-SHA256");
      verify.update(`${header}.${claims}`);
      const valid = verify.verify(publicKey, Buffer.from(signature!, "base64url"));
      const payload = JSON.parse(Buffer.from(claims!, "base64url").toString()) as {
        scope: string;
        iss: string;
      };
      if (!valid || !payload.scope.includes("webmasters.readonly")) {
        return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      }
      return new Response(JSON.stringify({ access_token: "token-1", expires_in: 3600 }));
    }
    if (url.includes("/searchAnalytics/query")) {
      if ((init?.headers as Record<string, string>).Authorization !== "Bearer token-1") {
        return new Response(JSON.stringify({ error: { message: "no" } }), { status: 401 });
      }
      return new Response(JSON.stringify({ rows, responseAggregationType: "byPage" }));
    }
    throw new Error(`Unexpected call to ${url}`);
  };
  return { http, calls };
}

/** Wikipedia's search answers from the fixtures; every other page is the usual fake. */
function fetcherWithWikipedia(): ContentFetcher {
  const base = fakeFetcher();
  return {
    async fetch(request) {
      const { hostname, pathname } = new URL(request.url);
      if (hostname === "en.wikipedia.org" && pathname.includes("/search/page")) {
        const body = fs.readFileSync(
          path.join(fixtureDir, "auto", "wikipedia-search-en.json"),
          "utf8"
        );
        return {
          url: request.url,
          finalUrl: request.url,
          status: 200,
          contentType: "application/json",
          size: body.length,
          body
        };
      }
      return base.fetch(request);
    }
  };
}

describe("built-in statistics (ADR-068)", () => {
  let dir: string;
  let now: number;
  const apps: Application[] = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-stats-"));
    now = Date.parse("2026-12-10T12:00:00Z");
  });

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.dispose()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const base = (db: string) => ({
    OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
    OPENBLOG_MEMORY_DB_PATH: db,
    OPENBLOG_LOG_LEVEL: "fatal",
    OPENBLOG_TAXONOMY_CATEGORIES: "News",
    OPENBLOG_EMBEDDINGS_PROVIDER: "none",
    OPENBLOG_QUALITY_MIN_WORDS: "1",
    OPENBLOG_QUALITY_MIN_H2: "0",
    OPENBLOG_QUALITY_MIN_OUTLINE_COVERAGE: "0",
    OPENBLOG_QUALITY_MIN_EDIT_RATIO: "0.0001",
    OPENBLOG_QUALITY_MAX_EDIT_RATIO: "10000",
    OPENBLOG_QUALITY_MAX_ATTEMPTS: "0"
  });

  const rows = (db: string, sql: string): Array<Record<string, unknown>> => {
    const handle = new Database(db, { readonly: true });
    try {
      return handle.prepare(sql).all() as Array<Record<string, unknown>>;
    } finally {
      handle.close();
    }
  };

  it("reads Search Console once a day and turns searches without an article into topics", async () => {
    const db = path.join(dir, "memory.db");
    const google = fakeGoogle([
      {
        keys: ["2026-12-05", "https://blog.example.com/a/", "home recording studio"],
        clicks: 3,
        impressions: 60,
        position: 8.2
      },
      {
        keys: ["2026-12-06", "https://blog.example.com/a/", "home recording studio"],
        clicks: 1,
        impressions: 30,
        position: 9
      },
      {
        keys: ["2026-12-06", "https://blog.example.com/b/", "rare query"],
        clicks: 0,
        impressions: 2,
        position: 40
      }
    ]);
    const app = await createApplication(
      loadEnv({
        ...base(db),
        OPENBLOG_SEARCH_CONSOLE_SITE: "sc-domain:blog.example.com",
        OPENBLOG_SEARCH_CONSOLE_CREDENTIALS: SERVICE_ACCOUNT
      }),
      {
        llm: fakeProvider() as never,
        fetcher: fetcherWithWikipedia(),
        statsHttp: google.http,
        clock: () => new Date(now)
      }
    );
    apps.push(app);

    await app.scheduler!.runOnce();

    // The token was asked with a valid signed assertion, then the rows of the last complete days.
    expect(google.calls.map((call) => new URL(call.url).pathname)).toEqual([
      "/token",
      "/webmasters/v3/sites/sc-domain%3Ablog.example.com/searchAnalytics/query"
    ]);
    expect(JSON.parse(google.calls[1]!.body)).toMatchObject({
      startDate: "2026-11-30",
      endDate: "2026-12-08",
      dimensions: ["date", "page", "query"]
    });
    expect(
      rows(db, "SELECT day, query, impressions FROM search_stats ORDER BY day, query")
    ).toEqual([
      { day: "2026-12-05", query: "home recording studio", impressions: 60 },
      { day: "2026-12-06", query: "home recording studio", impressions: 30 },
      { day: "2026-12-06", query: "rare query", impressions: 2 }
    ]);
    // 90 impressions and no article: a candidate grounded on a Wikipedia page.
    expect(rows(db, "SELECT title, source, url FROM topic_candidates")).toEqual([
      {
        title: "Home recording studio",
        source: "Search Console",
        url: "https://en.wikipedia.org/wiki/Home_recording"
      }
    ]);
    expect(app.stats!.report()).toMatchObject({
      searchConsole: { enabled: true, lastFetch: { rows: 3, error: null } },
      opportunities: []
    });

    // Not again within the day; again the next day.
    now += 2 * HOUR;
    await app.scheduler!.runOnce();
    expect(google.calls).toHaveLength(2);
    now += DAY;
    await app.scheduler!.runOnce();
    expect(google.calls).toHaveLength(4);
    expect(rows(db, "SELECT COUNT(*) AS n FROM topic_candidates")).toEqual([{ n: 1 }]);
  });

  it("records a refused key without stopping the scheduler", async () => {
    const db = path.join(dir, "memory.db");
    const google = fakeGoogle([]);
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    const app = await createApplication(
      loadEnv({
        ...base(db),
        OPENBLOG_SEARCH_CONSOLE_SITE: "sc-domain:blog.example.com",
        OPENBLOG_SEARCH_CONSOLE_CREDENTIALS: JSON.stringify({
          ...JSON.parse(SERVICE_ACCOUNT),
          private_key: other.export({ type: "pkcs8", format: "pem" }).toString()
        })
      }),
      {
        llm: fakeProvider() as never,
        fetcher: fakeFetcher(),
        statsHttp: google.http,
        clock: () => new Date(now)
      }
    );
    apps.push(app);

    expect((await app.scheduler!.runOnce()).status).toBe("nothing_to_do");
    expect(app.stats!.report().searchConsole.lastFetch).toMatchObject({
      rows: 0,
      error: expect.stringContaining("Google refused the service account key")
    });
    await expect(app.stats!.checkSearchConsole()).rejects.toThrow(/refused/);
  });

  describe("learning", () => {
    /** Judgments by title: equal for both, so only the rotation and the statistics decide. */
    const llm = {
      id: "fake",
      async generate(request: { prompt: string }) {
        if (request.prompt.includes("editor-in-chief planning a blog")) {
          return { text: profileReply(["Bread", "Coffee"]), model: "fake" };
        }
        if (request.prompt.includes("choosing what to write next")) {
          const titles = [...request.prompt.matchAll(/^Title: (.+)$/gm)].map((match) => match[1]!);
          return {
            text: JSON.stringify({
              judgments: titles.map((title, index) => ({
                id: index + 1,
                relevance: 8,
                timeliness: 5,
                value: 6,
                risk: 1,
                reason: `About ${title}`
              }))
            }),
            model: "fake"
          };
        }
        return fakeProvider().generate(request);
      }
    };

    /**
     * Six articles published a week ago, three per subject, the last on Coffee; two new
     * candidates, one per subject. `views` gives each subject's daily views.
     */
    async function scenario(sub: string, views: { Bread: number; Coffee: number } | null) {
      const base_ = path.join(dir, sub);
      fs.mkdirSync(base_, { recursive: true });
      const db = path.join(base_, "memory.db");
      const seed = await createSQLiteMemoryService({ filePath: db });
      const published = [
        ["Kneading flour basics", "Bread"],
        ["Espresso grinder settings", "Coffee"],
        ["Baguette crust secrets", "Bread"],
        ["Pour over technique", "Coffee"],
        ["Focaccia toppings ideas", "Bread"],
        ["Latte milk steaming", "Coffee"]
      ] as const;
      seed.backlog.upsertCollected(
        [
          ...published.map(([title, subject], index) => ({
            title,
            url: `https://example.com/old-${index}`,
            urlKey: `example.com/old-${index}`,
            source: "Feed",
            score: 50,
            breakdown: {},
            motivation: "seeded",
            subject
          })),
          ...(
            [
              ["Rye sourdough at home", "Bread"],
              ["Cold brew ratios", "Coffee"]
            ] as const
          ).map(([title, subject], index) => ({
            title,
            url: `https://example.com/new-${index}`,
            urlKey: `example.com/new-${index}`,
            source: "Feed",
            score: 60,
            breakdown: {},
            motivation: "seeded",
            subject
          }))
        ],
        { now: new Date(now - 10 * DAY) }
      );
      await seed.disconnect();
      const handle = new Database(db);
      const week = new Date(now - 7 * DAY).toISOString();
      published.forEach(([title, subject], index) => {
        const id = `00000000-0000-4000-8000-00000000000${index}`;
        const at = new Date(now - 7 * DAY + index * 60_000).toISOString();
        handle
          .prepare(
            `INSERT INTO workflows (id, name, topic, topic_normalized, status, metadata_json, started_at, completed_at, created_at, updated_at)
             VALUES (?, 'article-generation', ?, ?, 'published', '{}', ?, ?, ?, ?)`
          )
          .run(id, title, title.toLowerCase(), week, at, week, at);
        handle
          .prepare(
            `INSERT INTO articles (id, workflow_id, topic, title, tags_json, article_markdown, edited_markdown, seo_json, publish_remote_url, created_at, updated_at)
             VALUES (?, ?, ?, ?, '[]', '', '', '{}', ?, ?, ?)`
          )
          .run(`a${index}`, id, title, title, `https://blog.example.com/${index}/`, week, week);
        handle
          .prepare(
            "UPDATE topic_candidates SET status = 'used', workflow_id = ?, updated_at = ? WHERE title = ?"
          )
          .run(id, at, title);
        if (views) {
          for (let day = 0; day < 7; day += 1) {
            handle
              .prepare(
                "INSERT INTO page_views (workflow_id, day, referrer, views) VALUES (?, ?, 'blog', ?)"
              )
              .run(id, new Date(now - day * DAY).toISOString().slice(0, 10), views[subject]);
          }
        }
      });
      handle.close();

      const app = await createApplication(
        loadEnv({
          ...base(db),
          OPENBLOG_OUTPUT_DIR: path.join(base_, "out"),
          OPENBLOG_PUBLICATION_POLICY: "publish_if_gate_passes",
          OPENBLOG_AUTOPILOT: "true",
          OPENBLOG_CALENDAR_BUFFER: "0",
          OPENBLOG_SUBJECTS: "Bread\nCoffee",
          ...(views ? { OPENBLOG_STATS_TRACKER_URL: "https://stats.example.com" } : {})
        }),
        { llm: llm as never, fetcher: fakeFetcher(), clock: () => new Date(now) }
      );
      apps.push(app);
      const outcome = await app.scheduler!.runOnce();
      return { app, db, picked: outcome.status === "ran" ? outcome.candidate.title : null };
    }

    it("writes on the subject that performs better, and says why", async () => {
      // Without statistics the rotation decides: Coffee was written last, so Bread comes next.
      expect((await scenario("none", null)).picked).toBe("Rye sourdough at home");

      // Coffee articles are read ten times as much: its weight wins over the rotation.
      const { app, db, picked } = await scenario("stats", { Bread: 2, Coffee: 20 });
      expect(picked).toBe("Cold brew ratios");
      const weights = app.stats!.weights()!;
      expect(weights.articles).toBe(6);
      expect(weights.subjects.Coffee!.weight).toBeGreaterThan(1.3);
      expect(weights.subjects.Bread!.weight).toBeLessThan(0.7);
      expect(
        rows(db, "SELECT decision_note FROM topic_candidates WHERE title = 'Cold brew ratios'")[0]!
          .decision_note
      ).toMatch(/its subject performs ×1\.\d+ on this blog/);
      const report = app.stats!.report();
      expect(report.articles[0]).toMatchObject({ subject: "Coffee", views: 140 });
      expect(report.tracker.enabled).toBe(true);
    });
  });
});
