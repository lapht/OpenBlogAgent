import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildServer } from "../../apps/server/src/app";
import { checkGapTopics } from "../../packages/agents/src";
import { createApplication, type Application } from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";
import {
  createPoliteFetcher,
  discoverFeedLinks,
  FetchError,
  parseRobots,
  parseWikipediaLinks,
  parseWikipediaSearch,
  robotsAllow,
  wikipediaSearchUrl,
  type ContentFetcher
} from "../../packages/research/src";
import { profileReply } from "../mocks/profile-replies";

const autoDir = path.resolve(__dirname, "../fixtures/research/auto");
const fixture = (name: string) => fs.readFileSync(path.join(autoDir, name), "utf8");

describe("robots.txt", () => {
  const googleNews = [
    "User-agent: *",
    "Disallow: /",
    "Allow: /$",
    "Allow: /topics/",
    "",
    "User-agent: OpenBlogAgent",
    "Disallow: /private",
    "Allow: /private/ok$"
  ].join("\n");

  it("applies the longest match, Allow on a tie, and the group naming us", () => {
    const anyone = parseRobots(googleNews, "SomeBot/1.0");
    expect(robotsAllow(anyone, "/rss/search?q=x")).toBe(false);
    expect(robotsAllow(anyone, "/")).toBe(true);
    expect(robotsAllow(anyone, "/topics/abc")).toBe(true);
    const us = parseRobots(
      googleNews,
      "OpenBlogAgent/0.3 (+https://github.com/lapht/OpenBlogAgent)"
    );
    expect(robotsAllow(us, "/rss/search")).toBe(true);
    expect(robotsAllow(us, "/private/x")).toBe(false);
    expect(robotsAllow(us, "/private/ok")).toBe(true);
    expect(robotsAllow(parseRobots("", "x"), "/anything")).toBe(true);
    expect(robotsAllow(parseRobots("User-agent: *\nDisallow: /*.pdf$", "x"), "/a/b.pdf")).toBe(
      false
    );
  });
});

describe("polite fetcher", () => {
  function recordingFetcher(pages: Record<string, string> = {}) {
    const asked: string[] = [];
    const fetcher: ContentFetcher = {
      async fetch({ url }) {
        asked.push(url);
        const body = pages[url];
        if (body === undefined) {
          throw new FetchError({ code: "fetch_http_error", message: "404", url, status: 404 });
        }
        return { url, finalUrl: url, status: 200, contentType: "text/html", size: 1, body };
      }
    };
    return { fetcher, asked };
  }

  it("spaces requests to one host, caches, and honours robots.txt", async () => {
    let now = 0;
    const waits: number[] = [];
    const { fetcher, asked } = recordingFetcher({
      "https://a.example/robots.txt": "User-agent: *\nDisallow: /private",
      "https://a.example/one": "1",
      "https://a.example/two": "2",
      "https://b.example/one": "b"
    });
    const polite = createPoliteFetcher(fetcher, {
      minIntervalMs: 1000,
      clock: () => now,
      sleep: async (ms) => {
        waits.push(ms);
        now += ms;
      }
    });

    await polite.fetch({ url: "https://a.example/one" }, { cacheTtlMs: 60_000 });
    await polite.fetch({ url: "https://a.example/two" });
    await polite.fetch({ url: "https://b.example/one" });
    expect(waits).toEqual([1000]);
    await polite.fetch({ url: "https://a.example/one" }, { cacheTtlMs: 60_000 });
    expect(asked.filter((url) => url === "https://a.example/one")).toHaveLength(1);

    await expect(
      polite.fetch({ url: "https://a.example/private/x" }, { robots: true })
    ).rejects.toMatchObject({ code: "fetch_blocked" });
    // A site without robots.txt forbids nothing.
    expect(await polite.allowed("https://b.example/anything")).toBe(true);
    expect(asked).not.toContain("https://a.example/private/x");
  });
});

describe("Wikipedia and feed discovery parsing (recorded answers)", () => {
  it("reads a search in Italian and English", () => {
    const it = parseWikipediaSearch(fixture("wikipedia-search-it.json"), "it");
    expect(it[0]).toMatchObject({
      title: "Storia della fotografia",
      url: "https://it.wikipedia.org/wiki/Storia_della_fotografia"
    });
    expect(it[0]!.summary).not.toContain("<span");
    const en = parseWikipediaSearch(fixture("wikipedia-search-en.json"), "en");
    expect(en.map((page) => page.title)).toContain("Home recording");
    expect(wikipediaSearchUrl("pt-BR", "a b", 3)).toBe(
      "https://pt.wikipedia.org/w/rest.php/v1/search/page?q=a+b&limit=3"
    );
    expect(() => parseWikipediaSearch("{}", "en")).toThrow();
  });

  it("turns a page's external links into candidate sites, without catalogues and archives", () => {
    const sites = parseWikipediaLinks(fixture("wikipedia-links-it.json"));
    expect(sites).toContain("https://digilander.libero.it");
    expect(sites).toContain("http://science.howstuffworks.com");
    expect(sites.some((site) => /archive\.org|bnf\.fr|loc\.gov|d-nb\.info/.test(site))).toBe(false);
  });

  it("finds the feeds a page announces, without comment feeds", () => {
    expect(discoverFeedLinks(fixture("film-site.html"), "https://digilander.libero.it/")).toEqual([
      { url: "https://digilander.libero.it/feed.xml", title: "Articoli" }
    ]);
    expect(discoverFeedLinks("<p>no head</p>", "https://x.example/")).toEqual([]);
  });

  it("rejects gap proposals outside the subjects, excluded or already covered", () => {
    const input = {
      profile: JSON.parse(profileReply(["Bread"])),
      excluded: ["politics"],
      language: "en",
      covered: ["Sourdough starter basics"],
      count: 3
    };
    expect(() =>
      checkGapTopics([{ title: "Bread and politics", subject: "bread", reason: "x" }], input)
    ).toThrow(/excluded/);
    expect(() =>
      checkGapTopics([{ title: "Cheese", subject: "Cheese", reason: "x" }], input)
    ).toThrow(/not one of the subjects/);
    expect(() =>
      checkGapTopics([{ title: "Sourdough starter basics", subject: "Bread", reason: "x" }], input)
    ).toThrow(/already covered/);
    expect(
      checkGapTopics([{ title: "Rye loaves", subject: "bread", reason: "x" }], input)[0]!.subject
    ).toBe("Bread");
  });
});

describe("automatic sources from the subjects (ADR-061)", () => {
  let dir: string;
  let app: Application;
  let now: number;
  let asked: string[];
  let broken: Set<string>;
  let gapReplies: string[];

  const gapReply = (titles: string[]) =>
    JSON.stringify({
      topics: titles.map((title) => ({
        title,
        subject: "Fotografia analogica",
        reason: "Nessun articolo lo spiega ancora."
      }))
    });

  /** Recorded Wikipedia answers, two sites (one on topic), and nothing else. */
  function webFetcher(): ContentFetcher {
    const pages: Record<string, string> = {
      "https://digilander.libero.it/": fixture("film-site.html"),
      "https://digilander.libero.it/feed.xml": fixture("film-feed.xml"),
      "http://science.howstuffworks.com/": fixture("off-topic-site.html"),
      "https://science.howstuffworks.com/atom.xml": fixture("off-topic-feed.xml")
    };
    return {
      async fetch({ url }) {
        asked.push(url);
        const { hostname, pathname } = new URL(url);
        let body: string | undefined = pages[url];
        if (hostname.endsWith("wikipedia.org")) {
          body = pathname.includes("/search/page")
            ? fixture(`wikipedia-search-${hostname.startsWith("it") ? "it" : "en"}.json`)
            : fixture("wikipedia-links-it.json");
        }
        if (body === undefined || broken.has(url)) {
          throw new FetchError({
            code: "fetch_http_error",
            message: "Server answered 404",
            url,
            status: 404
          });
        }
        return {
          url,
          finalUrl: url,
          status: 200,
          contentType: "text/html",
          size: body.length,
          body
        };
      }
    };
  }

  const llm = {
    id: "fake",
    async generate(request: { prompt: string }) {
      const text = request.prompt.includes("looking for gaps")
        ? (gapReplies.shift() ?? gapReply(["Scegliere il primo rullino"]))
        : profileReply(["Fotografia analogica"], { language: "it" });
      return { text, model: "fake", usage: { totalTokens: 10, cost: 0.0005 } };
    }
  };

  const open = (extra: Record<string, string> = {}) =>
    createApplication(
      loadEnv({
        OPENBLOG_MEMORY_DB_PATH: path.join(dir, "memory.db"),
        OPENBLOG_LOG_LEVEL: "fatal",
        OPENBLOG_EMBEDDINGS_PROVIDER: "none",
        OPENBLOG_CONTENT_LANGUAGE: "it",
        OPENBLOG_SUBJECTS: "Fotografia analogica",
        OPENBLOG_EXCLUDED_SUBJECTS: "colore",
        // Gap analysis only in its own test.
        OPENBLOG_RESEARCH_MIN_FRESH: "0",
        ...extra
      }),
      { llm: llm as never, fetcher: webFetcher(), clock: () => new Date(now) }
    );

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-auto-"));
    now = Date.parse("2026-12-10T09:00:00Z");
    asked = [];
    broken = new Set();
    gapReplies = [];
    app = await open();
  });

  afterEach(async () => {
    await app.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const rows = (sql: string) => {
    const db = new Database(path.join(dir, "memory.db"), { readonly: true });
    try {
      return db.prepare(sql).all() as Array<Record<string, unknown>>;
    } finally {
      db.close();
    }
  };

  it("finds candidates with only subjects and language, keeps an on-topic feed and turns down the rest", async () => {
    const outcome = await app.research!.collect();

    // Wikipedia pages on topic, with their subject; the excluded subject never gets in.
    const wikipedia = outcome.candidates.filter((candidate) => candidate.source === "Wikipedia");
    expect(wikipedia.length).toBeGreaterThan(0);
    expect(wikipedia.every((candidate) => candidate.subject === "Fotografia analogica")).toBe(true);
    expect(outcome.candidates.some((candidate) => /colore/i.test(candidate.title))).toBe(false);

    // The site's own feed, on topic: kept, its on-topic entries are candidates.
    expect(outcome.automatic!.feedsAdded.map((source) => source.url)).toEqual([
      "https://digilander.libero.it/feed.xml"
    ]);
    const sources = rows("SELECT url, kind, status, subject FROM managed_sources ORDER BY url");
    expect(sources).toEqual(
      expect.arrayContaining([
        {
          url: "https://digilander.libero.it/feed.xml",
          kind: "feed",
          status: "active",
          subject: "Fotografia analogica"
        },
        { url: "http://science.howstuffworks.com", kind: "site", status: "rejected", subject: null }
      ])
    );
    const fromFeed = outcome.candidates.filter(
      (candidate) => candidate.source === "Pellicola e Camera Oscura"
    );
    expect(fromFeed.map((candidate) => candidate.title)).toEqual(
      expect.arrayContaining([
        "Sviluppare il bianco e nero in casa: la fotografia analogica passo per passo"
      ])
    );
    expect(fromFeed.some((candidate) => candidate.title.startsWith("Orari"))).toBe(false);
    // News of the site rank above evergreen pages.
    expect(outcome.candidates[0]!.source).toBe("Pellicola e Camera Oscura");

    // No key anywhere, and only Wikipedia and the sites themselves were asked.
    expect(asked.every((url) => !/[?&](key|api_key|apikey|token)=/i.test(url))).toBe(true);
    expect(
      asked.every((url) => /wikipedia\.org|digilander\.libero\.it|howstuffworks\.com/.test(url))
    ).toBe(true);
    // The robots.txt of a discovered site was read before its pages.
    expect(asked).toContain("https://digilander.libero.it/robots.txt");
  });

  it("lists the sources it keeps over the API, read-only", async () => {
    await app.research!.collect();
    const server = await buildServer({ application: app, apiKey: "k", dashboardRoot: false });
    try {
      const response = await server.inject({
        method: "GET",
        url: "/topics/sources",
        headers: { authorization: "Bearer k" }
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toMatchObject({ automatic: true, file: null });
      expect(body.managed[0]).toMatchObject({
        url: "https://digilander.libero.it/feed.xml",
        status: "active",
        subject: "Fotografia analogica"
      });
      const topics = await server.inject({
        method: "GET",
        url: "/topics?status=new",
        headers: { authorization: "Bearer k" }
      });
      expect(topics.json().candidates[0].subject).toBe("Fotografia analogica");
    } finally {
      await server.close();
    }
  });

  it("drops a kept feed that keeps failing", async () => {
    await app.research!.collect();
    broken.add("https://digilander.libero.it/feed.xml");
    for (let call = 0; call < 3; call += 1) {
      now += 3_600_000;
      await app.research!.collect();
    }
    expect(
      rows("SELECT status, failures, reason FROM managed_sources WHERE kind = 'feed'")
    ).toEqual([
      { status: "dropped", failures: 3, reason: expect.stringContaining("Failed 3 times") }
    ]);
  });

  it("drops a kept feed that drifts off topic", async () => {
    await app.research!.collect();
    const db = new Database(path.join(dir, "memory.db"));
    db.prepare(
      "UPDATE managed_sources SET url = 'https://science.howstuffworks.com/atom.xml' WHERE kind = 'feed'"
    ).run();
    db.close();
    for (let call = 0; call < 3; call += 1) {
      now += 3_600_000;
      await app.research!.collect();
    }
    expect(rows("SELECT status, reason FROM managed_sources WHERE kind = 'feed'")).toEqual([
      { status: "dropped", reason: "Off topic in 3 collections in a row" }
    ]);
  });

  it("asks for uncovered subtopics when few fresh candidates are left, at most daily", async () => {
    const first = await app.research!.collect();
    expect(first.automatic!.gap).toBeUndefined();
    await app.dispose();
    app = await open({ OPENBLOG_RESEARCH_MIN_FRESH: "50" });
    // The model first repeats a stored candidate: rejected and asked again.
    gapReplies.push(
      gapReply([
        "Scegliere il primo rullino",
        "Sviluppare il bianco e nero in casa: la fotografia analogica passo per passo"
      ])
    );
    now += 3_600_000;

    const outcome = await app.research!.collect();

    expect(outcome.automatic!.gap).toMatchObject({ proposed: 1, kept: 1 });
    const gap = rows(
      "SELECT title, source, url, subject FROM topic_candidates WHERE source = 'Gap analysis'"
    );
    expect(gap).toEqual([
      {
        title: "Scegliere il primo rullino",
        source: "Gap analysis",
        url: expect.stringMatching(/^https:\/\/it\.wikipedia\.org\/wiki\//),
        subject: "Fotografia analogica"
      }
    ]);
    // Grounded on a page that is not already another candidate.
    expect(
      rows(`SELECT COUNT(*) AS n FROM topic_candidates WHERE url = '${gap[0]!.url as string}'`)
    ).toEqual([{ n: 1 }]);
    // Its cost counts toward the limits.
    expect(rows("SELECT kind FROM model_usage WHERE kind = 'gap'")).toHaveLength(1);

    now += 3_600_000;
    expect((await app.research!.collect()).automatic!.gap).toBeUndefined();
    now += 86_400_000;
    expect((await app.research!.collect()).automatic!.gap).toBeDefined();
  });

  it("leaves the automatic sources off when asked", async () => {
    await app.dispose();
    app = await open({ OPENBLOG_RESEARCH_AUTO_SOURCES: "false" });
    await expect(app.research!.collect()).rejects.toMatchObject({ code: "sources_not_configured" });
    expect(asked).toEqual([]);
  });
});
