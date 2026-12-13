import fs from "node:fs";
import path from "node:path";

import type { ContentFetcher } from "../../packages/research/src";
import { agentOf, COVER_REPLY, NO_CLAIMS } from "./routed-provider";

const fixtureDir = path.resolve(__dirname, "../fixtures/research");
const fixture = (name: string) => fs.readFileSync(path.join(fixtureDir, name), "utf8");

/**
 * Feeds from the research fixtures; `page` may answer a URL (a published post); any other page
 * is a readable article.
 */
export function fakeFetcher(
  page?: (url: string) => { status: number; body: string } | undefined
): ContentFetcher {
  const feeds: Record<string, string> = {
    "https://example.com/feed.xml": fixture("rss.xml"),
    "https://other.example.org/atom.xml": fixture("atom.xml"),
    "https://docs.example.net/sitemap.xml": fixture("sitemap.xml")
  };
  return {
    async fetch({ url }) {
      const answer = page?.(url) ?? {
        status: 200,
        body: feeds[url] ?? "Plain words about the subject of this page. ".repeat(30)
      };
      return {
        url,
        finalUrl: url,
        status: answer.status,
        contentType: "text/html",
        size: answer.body.length,
        body: answer.body
      };
    }
  };
}

export interface FakeProviderOptions {
  /** Whether the editor's text of this call (1-based) is long enough to pass the word limit. */
  long?: (editorCall: number) => boolean;
  /** While it returns true (a plain error) or an error, every call fails: an outage. */
  down?: () => boolean | Error;
  /** Provider-reported cost (USD) of every call. */
  cost?: () => number;
}

/** A provider that writes a distinct, grounded article per run (unique title and slug). */
export function fakeProvider(options: FakeProviderOptions = {}) {
  let seo = 0;
  let editor = 0;
  const calls = { writer: 0, editor: 0, total: 0 };
  return {
    id: "fake",
    calls,
    async generate(request: { prompt: string }) {
      calls.total += 1;
      const down = options.down?.();
      if (down instanceof Error) throw down;
      if (down) throw Object.assign(new Error("provider down"), { code: "unavailable" });
      const urls = [...new Set(request.prompt.match(/https?:\/\/[^\s)"'\]]+/g) ?? [])].join(" ");
      const agent = agentOf(request.prompt);
      const reply = (text: string) => ({
        text,
        model: "fake",
        usage: { totalTokens: 10, cost: options.cost?.() ?? 0 }
      });
      switch (agent) {
        case "planner":
          return reply(JSON.stringify(["Intro", "Body", "Conclusion"]));
        case "writer":
          calls.writer += 1;
          return reply(`Article body, based on ${urls}`);
        case "editor": {
          editor += 1;
          calls.editor += 1;
          const long = options.long?.(editor) ?? true;
          const words = long ? "Many careful words here. ".repeat(20) : "Too short.";
          return reply(
            JSON.stringify({ editedText: `${words} Based on ${urls}`, changesSummary: "tidied" })
          );
        }
        case "seo":
          seo += 1;
          return reply(
            JSON.stringify({
              title: `Title number ${seo}`,
              metaDescription: "A description",
              slug: `title-number-${seo}`,
              h1: "A H1",
              headings: [{ level: "H2", text: "Intro" }]
            })
          );
        case "factcheck":
          return reply(NO_CLAIMS);
        case "cover":
          return reply(COVER_REPLY);
        default:
          return reply(JSON.stringify({ category: "News", tags: ["alpha"] }));
      }
    }
  };
}
