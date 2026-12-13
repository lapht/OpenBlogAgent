import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApplication, type Application } from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";
import type { ContentFetcher } from "../../packages/research/src";
import { goodArticle } from "../fixtures/articles";
import { routedProvider, type Reply } from "../mocks/routed-provider";

const PAGE = fs.readFileSync(path.resolve(__dirname, "../fixtures/research/page.html"), "utf8");
const SOURCE = "https://news.example.com/posts/caching-2026";

const outline = ["Why caching matters", "Choosing a cache strategy", "Invalidation in practice"];
const seo = JSON.stringify({
  title: "Caching made simple",
  metaDescription: "How to cache well.",
  slug: "caching-made-simple",
  h1: "Caching",
  headings: [{ level: "H2", text: "Why caching matters" }]
});

const TRUE_CLAIM = "Edge caches cut median latency by 38% in the 2026 benchmark [1].";
const FALSE_CLAIM = "Half of all websites use an edge cache [1].";
const written = `${TRUE_CLAIM} ${FALSE_CLAIM}\n\n${goodArticle}`;
const fixed = `${TRUE_CLAIM}\n\n${goodArticle}`;

const supported = {
  claim: "Edge caches cut median latency by 38% in 2026.",
  verdict: "supported",
  source: 1,
  excerpt: "Edge caches cut median latency by 38% in the 2026 benchmark"
};
const unsupported = {
  claim: "Half of all websites use an edge cache.",
  verdict: "unsupported",
  source: null,
  excerpt: null
};
const verdicts = (...claims: object[]) => JSON.stringify({ claims });

const silent = { info() {}, warn() {}, error() {}, debug() {} };

let dir: string;
let apps: Application[];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-factcheck-"));
  apps = [];
});

afterEach(async () => {
  await Promise.all(apps.map((app) => app.dispose()));
  fs.rmSync(dir, { recursive: true, force: true });
});

async function start(factcheck: Reply[], env: Record<string, string> = {}) {
  const llm = routedProvider({
    planner: [JSON.stringify(outline)],
    writer: [written],
    editor: [JSON.stringify({ editedText: written, changesSummary: "tidied" })],
    seo: [seo],
    classification: [JSON.stringify({ category: "News", tags: ["ai"] })],
    factcheck
  });
  const fetcher: ContentFetcher = {
    async fetch({ url }) {
      return {
        url,
        finalUrl: url,
        status: 200,
        contentType: "text/html",
        size: PAGE.length,
        body: PAGE
      };
    }
  };
  const app = await createApplication(
    loadEnv({
      OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
      OPENBLOG_MEMORY_DB_PATH: path.join(dir, "memory.db"),
      OPENBLOG_TAXONOMY_CATEGORIES: "News",
      OPENBLOG_TAXONOMY_TAGS: "ai",
      OPENBLOG_PUBLICATION_POLICY: "publish_if_gate_passes",
      OPENBLOG_QUALITY_MAX_ATTEMPTS: "1",
      OPENBLOG_LOG_LEVEL: "fatal",
      ...env
    }),
    { llm: llm as never, logger: silent, fetcher }
  );
  apps.push(app);
  return { app, llm };
}

const published = () => fs.readFileSync(path.join(dir, "out", "caching-made-simple.md"), "utf8");

describe("fact-check end to end (ADR-064)", () => {
  it("corrects a claim the sources do not back, then publishes with citations, sources, the box and the AI note", async () => {
    const { app, llm } = await start([
      verdicts(supported, unsupported),
      fixed,
      verdicts(supported)
    ]);

    const result = await app.workflow.run({ topic: "Caching", sources: [SOURCE] });

    expect(result.status).toBe("published");
    const fix = llm.prompts.filter((entry) => entry.agent === "factcheck")[1]!.prompt;
    expect(fix).toContain("(unsupported) Half of all websites use an edge cache.");

    const file = published();
    expect(file).not.toContain("Half of all websites");
    expect(file).toContain(`38% in the 2026 benchmark [[1]](${SOURCE}).`);
    expect(file).toContain(`## Sources\n\n1. [Caching & Latency`);
    expect(file).toContain("> - Claims checked: 2");
    expect(file).toContain("> - Sources consulted: 1");
    expect(file).toContain("> - Claims corrected or removed: 1");
    expect(file).toContain(
      "_This article was written with the help of artificial intelligence and checked"
    );

    // The report is stored with the run; the cost of the step is tracked like any other.
    const view = await app.getRunArticle(result.workflowId!);
    expect(view!.verification).toMatchObject({
      checked: 2,
      sources: 1,
      claims: [{ verdict: "supported", source: 1, url: SOURCE, excerpt: supported.excerpt }],
      corrected: [{ claim: unsupported.claim, verdict: "unsupported" }]
    });
    const run = await app.getRun(result.workflowId!);
    const step = run!.steps.find((entry) => entry.step === "fact_check")!;
    expect(step.usage).toMatchObject({ calls: 3 });
    expect(run!.steps.map((entry) => entry.step)).toEqual([
      "read_sources",
      "planner",
      "writer",
      "editor",
      "fact_check",
      "seo",
      "duplicate_check",
      "quality",
      "classification",
      "cover_image",
      "finish",
      "publisher"
    ]);
  });

  it("never publishes a claim that stays unsupported: the gate fails with claim_unsupported", async () => {
    // Each attempt: check, a fix that keeps the claim, check again.
    const attempt = [verdicts(supported, unsupported), written, verdicts(supported, unsupported)];
    const { app } = await start([...attempt, ...attempt]);

    const result = await app.workflow.run({ topic: "Caching", sources: [SOURCE] });

    expect(result.status).toBe("needs_review");
    expect(fs.existsSync(path.join(dir, "out", "caching-made-simple.md"))).toBe(false);
    const view = await app.getRunArticle(result.workflowId!);
    expect(view!.quality!.violations.map((violation) => violation.code)).toContain(
      "claim_unsupported"
    );
    // The writer was asked once more, with the claim in its feedback.
    const run = await app.getRun(result.workflowId!);
    expect(run!.steps.filter((entry) => entry.step === "writer")).toHaveLength(2);
  });

  it("with the check and the note off, publishes the grounded article with its sources only", async () => {
    const { app, llm } = await start([], {
      OPENBLOG_FACT_CHECK: "false",
      OPENBLOG_AI_NOTE: "false"
    });

    const result = await app.workflow.run({ topic: "Caching", sources: [SOURCE] });

    expect(result.status).toBe("published");
    expect(llm.calls("factcheck")).toBe(0);
    const file = published();
    expect(file).toContain("## Sources");
    expect(file).toContain("Half of all websites");
    expect(file).not.toContain("How this article was verified");
    expect(file).not.toContain("artificial intelligence");
    expect((await app.getRunArticle(result.workflowId!))!.verification).toBeNull();
  });

  it("an article without sources gets only the AI note, in the blog's language or the configured text", async () => {
    const { app } = await start([], { OPENBLOG_AI_NOTE_TEXT: "Scritto con l'aiuto di un'IA." });

    const result = await app.workflow.run({ topic: "Caching" });

    expect(result.status).toBe("published");
    const file = published();
    expect(file).toContain("_Scritto con l'aiuto di un'IA._");
    expect(file).not.toContain("## Sources");
  });
});
