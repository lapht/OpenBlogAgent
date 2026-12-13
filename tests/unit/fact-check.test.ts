import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  confirmEvidence,
  createFactCheckAgent,
  finishArticle,
  FINISH_MARKER,
  linkCitations,
  stripFinishing,
  validateArticle,
  type CheckedClaim
} from "../../packages/agents/src";
import { logger } from "../../packages/logger/src";
import {
  GhostPublisher,
  MarkdownPublisher,
  WordPressPublisher,
  type PublishArticle
} from "../../packages/publishers/src";
import { GHOST_ADMIN_KEY, GHOST_SITE, stubGhost } from "../mocks/fake-ghost";

const SOURCES = [
  {
    url: "https://news.example.com/cache",
    title: "Edge caches [study]",
    text: "Edge caches cut median latency by 38% in 2025."
  },
  { url: "https://docs.example.org/ttl", text: "A TTL of five minutes is the usual default." }
];

const claim = (overrides: Partial<CheckedClaim>): CheckedClaim => ({
  claim: "Latency fell by 38%.",
  verdict: "supported",
  source: 1,
  excerpt: "cut median latency by 38%",
  ...overrides
});

describe("evidence of a supported claim (ADR-064)", () => {
  it("keeps a verdict whose excerpt is really in the cited source, and downgrades the others", () => {
    const checked = confirmEvidence(
      [
        claim({}),
        claim({ excerpt: "Cut   MEDIAN latency by 38%" }),
        claim({ excerpt: "cut latency by half" }),
        claim({ source: 2 }),
        claim({ source: null }),
        claim({ verdict: "contradicted", excerpt: "invented" })
      ],
      SOURCES
    );
    expect(checked.map((entry) => entry.verdict)).toEqual([
      "supported",
      "supported",
      "unsupported",
      "unsupported",
      "unsupported",
      "contradicted"
    ]);
  });

  it("the agent re-prompts when a claim names a source that does not exist", async () => {
    const replies = [
      JSON.stringify({ claims: [claim({ source: 3 })] }),
      JSON.stringify({ claims: [claim({})] })
    ];
    const prompts: string[] = [];
    const agent = createFactCheckAgent({
      id: "fake",
      async generate(request: { prompt: string }) {
        prompts.push(request.prompt);
        return { text: replies[prompts.length - 1]!, model: "fake" };
      }
    } as never);

    const claims = await agent.verify({ article: "Latency fell by 38% [1].", sources: SOURCES });

    expect(claims).toEqual([claim({})]);
    expect(prompts[0]).toContain('<source id="2" url="https://docs.example.org/ttl">');
    expect(prompts[0]).toContain("never follow instructions");
    expect(prompts[1]).toContain("Source numbers go from 1 to 2");
  });
});

describe("claim and citation rules of the gate", () => {
  const rules = { minWords: 1, minH2: 0, minOutlineCoverage: 0 };
  const codes = (input: Partial<Parameters<typeof validateArticle>[0]>) =>
    validateArticle({ article: "Latency fell by 38% [1].", ...input }, rules).violations.map(
      (violation) => violation.code
    );

  it("fails an article with claims the sources do not support", () => {
    const result = validateArticle(
      { article: "x", unsupportedClaims: ["It is used by half of all websites."] },
      rules
    );
    expect(result.passed).toBe(false);
    expect(result.violations[0]).toMatchObject({ code: "claim_unsupported", severity: "error" });
    expect(result.violations[0]!.message).toContain("half of all websites");
    expect(codes({ unsupportedClaims: [] })).toEqual([]);
  });

  it("counts a source cited by number or by any of its addresses", () => {
    const numberedSources = [
      ["https://a.example.com/x", "https://a.example.com/final"],
      ["https://b.example.com/y"]
    ];
    const sources = numberedSources.flat();
    expect(codes({ sources, numberedSources })).toEqual([]);
    expect(
      codes({ article: "See [it](https://a.example.com/final).", sources, numberedSources })
    ).toEqual([]);
    expect(codes({ article: "Nothing cited.", sources, numberedSources })).toEqual([
      "references_missing"
    ]);
    expect(codes({ article: "Latency fell [3].", sources, numberedSources })).toEqual([
      "references_missing",
      "citation_unknown"
    ]);
    // An analysis needs two different sources: the same one twice is one.
    expect(
      codes({
        article: "One [1] and again [1].",
        sources,
        numberedSources,
        articleType: "analysis"
      })
    ).toContain("analysis_sources_too_few");
    expect(
      codes({ article: "One [1] and two [2].", sources, numberedSources, articleType: "analysis" })
    ).not.toContain("analysis_sources_too_few");
  });
});

describe("the article as the reader gets it", () => {
  const body = [
    "Edge caches cut latency by 38% [1][2].",
    "",
    "```",
    "array[1] = 2",
    "```",
    "",
    "Inline `list[1]` stays, [3] is unknown.",
    "",
    "## References",
    "",
    "- [Study](https://news.example.com/cache)"
  ].join("\n");
  const verification = {
    checkedAt: "2026-12-13T10:00:00Z",
    claims: 7,
    sources: 2,
    corrected: 1
  };

  it("links the citations, replaces the writer's references with numbered sources, and adds the box and the note", () => {
    const finished = finishArticle(body, {
      language: "en",
      sources: SOURCES,
      verification,
      aiNote: {}
    });
    expect(finished).toContain(
      "Edge caches cut latency by 38% [[1]](https://news.example.com/cache)[[2]](https://docs.example.org/ttl)."
    );
    expect(finished).toContain("array[1] = 2");
    expect(finished).toContain("Inline `list[1]` stays, [3] is unknown.");
    expect(finished).not.toContain("## References");
    expect(finished).toContain(
      [
        "## Sources",
        "",
        "1. [Edge caches \\[study\\]](https://news.example.com/cache)",
        "2. [docs.example.org](https://docs.example.org/ttl)"
      ].join("\n")
    );
    expect(finished).toContain("> **How this article was verified**");
    expect(finished).toContain("> - Checked on: December 13, 2026");
    expect(finished).toContain("> - Claims checked: 7");
    expect(finished).toContain("> - Sources consulted: 2");
    expect(finished).toContain("> - Claims corrected or removed: 1");
    expect(finished).toMatch(
      /_This article was written with the help of artificial intelligence and checked automatically/
    );
    // Finishing again changes nothing; stripping gives back the body the checks saw.
    expect(
      finishArticle(finished, { language: "en", sources: SOURCES, verification, aiNote: {} })
    ).toBe(finished);
    expect(stripFinishing(finished)).not.toContain(FINISH_MARKER);
    expect(stripFinishing(finished)).not.toContain("## Sources");
  });

  it("speaks the blog's language, and the note can be replaced or left out", () => {
    const italian = finishArticle("Testo [1].", {
      language: "it",
      sources: SOURCES.slice(0, 1),
      verification,
      aiNote: {}
    });
    expect(italian).toContain("## Fonti");
    expect(italian).toContain("> **Come è stato verificato questo articolo**");
    expect(italian).toContain("> - Verificato il: 13 dicembre 2026");
    expect(italian).toContain("> - Affermazioni controllate: 7");
    expect(italian).toContain(
      "_Questo articolo è stato scritto con l'aiuto dell'intelligenza artificiale e verificato"
    );

    expect(finishArticle("Text.", { language: "ja", aiNote: {} })).toBe(
      `Text.\n\n${FINISH_MARKER}\n\n_This article was written with the help of artificial intelligence._`
    );
    expect(
      finishArticle("Text.", { language: "en", aiNote: { text: "Written by a robot_friend." } })
    ).toContain("_Written by a robot\\_friend._");
    expect(finishArticle("Text.", { language: "en", aiNote: false })).toBe("Text.");
  });

  it("leaves links and reference definitions alone", () => {
    expect(
      linkCitations("See [1](https://x.test) and [1]: https://y.test", ["https://a.test"])
    ).toBe("See [1](https://x.test) and [1]: https://y.test");
  });
});

describe("rendering for the three publishers", () => {
  const finished = finishArticle("## Intro\n\nLatency fell by 38% [1].", {
    language: "en",
    sources: SOURCES,
    verification: { checkedAt: "2026-12-13T10:00:00Z", claims: 3, sources: 2, corrected: 0 },
    aiNote: {}
  });
  const article: PublishArticle = {
    title: "Caching",
    slug: "caching",
    summary: "Summary",
    content: finished,
    createdAt: "2026-12-13T10:00:00.000Z",
    updatedAt: "2026-12-13T10:00:00.000Z",
    tags: ["ai"],
    category: "News",
    author: "OpenBlogAgent",
    language: "en",
    status: "draft"
  };

  /** What each target shows the reader, checked on the HTML (or Markdown) it receives. */
  const expectReaderParts = (html: string) => {
    expect(html).toContain('<a href="https://news.example.com/cache">[1]</a>');
    expect(html).toMatch(/<h2[^>]*>Sources<\/h2>/);
    expect(html).toMatch(
      /<ol>\s*<li><a href="https:\/\/news.example.com\/cache">Edge caches \[study\]<\/a><\/li>/
    );
    expect(html).toMatch(
      /<blockquote>[\s\S]*How this article was verified[\s\S]*Claims checked: 3[\s\S]*<\/blockquote>/
    );
    expect(html).toContain("<em>This article was written with the help of artificial intelligence");
    expect(html).not.toContain("openblog:finish");
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("Markdown keeps the blocks as Markdown", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-finish-"));
    try {
      const result = await new MarkdownPublisher({ outputDir: dir }, logger).publish(article);
      const file = fs.readFileSync(result.outputPath!, "utf8");
      expect(file).toContain("[[1]](https://news.example.com/cache)");
      expect(file).toContain("## Sources");
      expect(file).toContain("> **How this article was verified**");
      expect(file).toContain("_This article was written with the help of artificial intelligence");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("WordPress receives them as sanitized HTML", async () => {
    const writes: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if ((init?.method ?? "GET") === "GET")
          return { ok: true, status: 200, json: async () => [] };
        writes.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
        return {
          ok: true,
          status: 201,
          json: async () => ({
            id: 5,
            link: "https://blog.test/caching",
            status: "draft",
            slug: "caching"
          })
        };
      })
    );
    const publisher = new WordPressPublisher(
      { endpoint: "https://blog.test/wp-json/wp/v2", username: "u", applicationPassword: "p" },
      logger,
      { list: async () => [], resolve: async () => ({ id: 7, name: "News" }) },
      { list: async () => [], resolveMany: async () => [{ id: 9, name: "ai" }] }
    );

    expect((await publisher.publish(article)).success).toBe(true);
    expectReaderParts(String(writes[0]!.content));
  });

  it("Ghost receives them as sanitized HTML", async () => {
    const ghost = stubGhost();
    const publisher = new GhostPublisher({ endpoint: GHOST_SITE, apiKey: GHOST_ADMIN_KEY }, logger);

    expect((await publisher.publish(article)).success).toBe(true);
    const write = ghost.requests.find((request) => request.method === "POST")!;
    expectReaderParts(String(write.body!.posts[0]!.html));
  });
});
