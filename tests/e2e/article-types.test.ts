import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApplication, type Application } from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";
import { createSQLiteMemoryService } from "../../packages/storage/src";
import { goodArticle } from "../fixtures/articles";
import { routedProvider, type Reply } from "../mocks/routed-provider";

const outline = ["Why caching matters", "Choosing a cache strategy", "Invalidation in practice"];
const seo = JSON.stringify({
  title: "Caching made simple",
  metaDescription: "How to cache well.",
  slug: "caching-made-simple",
  h1: "Caching",
  headings: [{ level: "H2", text: "Why caching matters" }]
});
const edited = (text: string) => JSON.stringify({ editedText: text, changesSummary: "tidied" });
const steps = "## The steps\n\n1. Install the cache.\n2. Configure it.\n3. Measure the effect.";
const table =
  "## Side by side\n\n| Option | Speed |\n| --- | --- |\n| Redis | fast |\n| Memcached | fast |";

/** The newest run as the runs list shows it. */
async function latestRun() {
  const memory = await createSQLiteMemoryService({ filePath: path.join(dir, "memory.db") });
  try {
    return (await memory.memoryService.listWorkflows(1))[0]!;
  } finally {
    await memory.disconnect();
  }
}

const silent = { info() {}, warn() {}, error() {}, debug() {} };

let dir: string;
let apps: Application[];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-types-"));
  fs.mkdirSync(path.join(dir, "prompts"));
  apps = [];
});

afterEach(async () => {
  await Promise.all(apps.map((app) => app.dispose()));
  fs.rmSync(dir, { recursive: true, force: true });
});

async function start(queues: Record<"writer" | "editor", Reply[]>) {
  const llm = routedProvider({
    planner: [JSON.stringify(outline)],
    seo: [seo],
    classification: [JSON.stringify({ category: "News", tags: ["ai"] })],
    ...queues
  });
  const app = await createApplication(
    loadEnv({
      OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
      OPENBLOG_MEMORY_DB_PATH: path.join(dir, "memory.db"),
      OPENBLOG_TAXONOMY_CATEGORIES: "News",
      OPENBLOG_TAXONOMY_TAGS: "ai",
      OPENBLOG_PUBLICATION_POLICY: "publish_if_gate_passes",
      OPENBLOG_PROMPTS_DIR: path.join(dir, "prompts"),
      OPENBLOG_LOG_LEVEL: "fatal"
    }),
    { llm: llm as never, logger: silent }
  );
  apps.push(app);
  return { app, llm };
}

describe("article types end to end (ADR-063)", () => {
  it("a tutorial without numbered steps is sent back to the writer, then published with them", async () => {
    const { app, llm } = await start({
      writer: [goodArticle, `${goodArticle}\n\n${steps}`],
      editor: [edited(goodArticle), edited(`${goodArticle}\n\n${steps}`)]
    });

    const result = await app.workflow.run({ topic: "Caching", articleType: "tutorial" });

    expect(result.status).toBe("published");
    const planner = llm.prompts.find((entry) => entry.agent === "planner")!.prompt;
    expect(planner).toContain("Article type: tutorial.");
    const writers = llm.prompts.filter((entry) => entry.agent === "writer");
    expect(writers).toHaveLength(2);
    expect(writers[0]!.prompt).toContain("numbered Markdown list");
    expect(writers[1]!.prompt).toContain("[tutorial_steps_missing]");
    // The configured 1000-2200 range, scaled for a tutorial.
    expect(writers[0]!.prompt).toContain("between 900 and 2200 words");

    expect((await latestRun()).articleType).toBe("tutorial");
  });

  it("a comparison uses its own prompt override and is published with its table", async () => {
    fs.writeFileSync(
      path.join(dir, "prompts", "writer.comparison.md"),
      "You are a blog writer who compares fairly. Compare for {{topic}}."
    );
    const article = `${goodArticle}\n\n${table}`;
    const { app, llm } = await start({ writer: [article], editor: [edited(article)] });

    const result = await app.workflow.run({ topic: "Caching", articleType: "comparison" });

    expect(result.status).toBe("published");
    const writer = llm.prompts.find((entry) => entry.agent === "writer")!.prompt;
    expect(writer).toContain("Compare for Caching.");
    expect(writer).toContain("Article type: comparison.");
    expect((await latestRun()).articleType).toBe("comparison");
  });

  it("a run without a type is the generic article and ignores a type's override", async () => {
    fs.writeFileSync(
      path.join(dir, "prompts", "writer.comparison.md"),
      "You are a blog writer who compares fairly. Compare for {{topic}}."
    );
    const plain = await start({ writer: [goodArticle], editor: [edited(goodArticle)] });
    expect((await plain.app.workflow.run({ topic: "Caching basics" })).status).toBe("published");
    const plainWriter = plain.llm.prompts.find((entry) => entry.agent === "writer")!.prompt;
    expect(plainWriter).toContain("You are a clear and concise technical blog writer.");
    expect(plainWriter).not.toContain("Article type");
    expect((await latestRun()).articleType).toBeNull();
  });
});
