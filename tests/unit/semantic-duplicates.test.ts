import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

import { parseCommand } from "../../apps/cli/src/args";
import { createApplication } from "../../packages/app/src";
import { cosineSimilarity, createSemanticIndex } from "../../packages/app/src/semantic";
import { loadEnv } from "../../packages/config/src";
import { createArticleGenerationWorkflow } from "../../packages/graph/src/workflows/article-generation-workflow";
import { OllamaProvider } from "../../packages/providers/src/ollama";
import { scoreCandidate } from "../../packages/research/src/topics/scoring";
import { createSQLiteMemoryService } from "../../packages/storage/src/memory";
import { fakeEmbeddings } from "../mocks/fake-embeddings";
import { lenientQuality } from "../mocks/lenient-quality";
import { scriptedProvider } from "../mocks/scripted-provider";

const logger = { info() {}, warn() {}, error() {}, debug() {} };

const replies = (title: string, description: string, slug: string) => [
  JSON.stringify(["Intro", "Body", "Conclusion"]),
  "Article body",
  JSON.stringify({ editedText: "Edited body", changesSummary: "tidied" }),
  JSON.stringify({
    title,
    metaDescription: description,
    slug,
    h1: title,
    headings: [{ level: "H2", text: "Intro" }]
  }),
  JSON.stringify({ category: "General", tags: [] })
];

const KUBERNETES = replies(
  "How to deploy apps on Kubernetes",
  "A guide to deploying applications on Kubernetes",
  "deploy-apps-kubernetes"
);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

async function store() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-semantic-"));
  dirs.push(dir);
  const filePath = path.join(dir, "memory.db");
  const handle = await createSQLiteMemoryService({ filePath });
  const rows = (sql: string) => {
    const db = new Database(filePath, { readonly: true });
    try {
      return db.prepare(sql).all() as Array<Record<string, unknown>>;
    } finally {
      db.close();
    }
  };
  return { handle, rows };
}

type Handle = Awaited<ReturnType<typeof createSQLiteMemoryService>>;

function workflowWith(
  handle: Handle,
  llm: ReturnType<typeof scriptedProvider>,
  semantic?: ReturnType<typeof createSemanticIndex>
) {
  return createArticleGenerationWorkflow({
    logger,
    llm,
    memory: handle.memoryService,
    quality: lenientQuality,
    publicationPolicy: "publish_if_gate_passes",
    semantic,
    publisher: { publish: async () => ({ success: true, publisherId: "f", publisherName: "F" }) }
  });
}

const indexFor = (
  handle: Handle,
  embeddings: ReturnType<typeof fakeEmbeddings>,
  model = "fake-embed"
) =>
  createSemanticIndex({
    provider: embeddings.provider,
    model,
    store: handle.embeddings,
    threshold: 0.9
  });

describe("semantic duplicate detection", () => {
  it("makes no embedding call and changes nothing when off", async () => {
    const { handle, rows } = await store();
    const llm = scriptedProvider(...KUBERNETES, ...KUBERNETES);
    const workflow = workflowWith(handle, llm);

    expect((await workflow.run({ topic: "Deploying apps on Kubernetes" })).status).toBe(
      "published"
    );
    // A paraphrase is not caught without embeddings: only exact checks run.
    const second = await workflow.run({ topic: "Shipping applications to k8s" });
    expect(second.failure?.code).toBe("duplicate_slug");
    expect(rows("SELECT * FROM embeddings")).toEqual([]);
    await handle.disconnect();
  });

  it("stops a paraphrased topic of a stored article before any text generation", async () => {
    const { handle, rows } = await store();
    const embeddings = fakeEmbeddings();
    const semantic = indexFor(handle, embeddings);

    const first = await workflowWith(handle, scriptedProvider(...KUBERNETES), semantic).run({
      topic: "Deploying apps on Kubernetes"
    });
    expect(first.status).toBe("published");
    // Nothing stored yet when the first topic is checked: no call for it.
    expect(embeddings.calls).toEqual([
      ["How to deploy apps on Kubernetes\nA guide to deploying applications on Kubernetes"]
    ]);
    expect(rows("SELECT kind, ref_id, model, dimension FROM embeddings")).toEqual([
      { kind: "article", ref_id: first.workflowId, model: "fake:fake-embed", dimension: 14 }
    ]);

    const llm = scriptedProvider(...KUBERNETES);
    const second = await workflowWith(handle, llm, semantic).run({
      topic: "Shipping applications to k8s: a walkthrough"
    });

    expect(second.status).toBe("duplicate");
    expect(second.failure).toMatchObject({
      step: "duplicate_topic_check",
      code: "duplicate_semantic"
    });
    expect(second.failure?.message).toContain(`run ${first.workflowId}`);
    expect(second.status === "duplicate" && second.duplicateOf).toMatchObject({
      matchedOn: "semantic",
      workflowId: first.workflowId,
      score: expect.any(Number)
    });
    if (second.status === "duplicate") expect(second.duplicateOf.score).toBeGreaterThanOrEqual(0.9);
    expect(llm.prompts).toHaveLength(0);
    expect(
      rows(
        `SELECT status, duplicate_of_workflow_id, error_code FROM workflows WHERE id = '${second.workflowId}'`
      )
    ).toEqual([
      {
        status: "duplicate",
        duplicate_of_workflow_id: first.workflowId,
        error_code: "duplicate_semantic"
      }
    ]);
    await handle.disconnect();
  });

  it("catches a generated article close to a stored one in duplicate_check", async () => {
    const { handle } = await store();
    const semantic = indexFor(handle, fakeEmbeddings());
    await workflowWith(handle, scriptedProvider(...KUBERNETES), semantic).run({
      topic: "Deploying apps on Kubernetes"
    });

    // An unrelated topic whose article comes out as the same subject with other words.
    const llm = scriptedProvider(
      ...replies(
        "Shipping services to k8s",
        "Walkthrough for deployment of services on k8s",
        "shipping-services-k8s"
      )
    );
    const result = await workflowWith(handle, llm, semantic).run({ topic: "Platform notes" });

    expect(result.status).toBe("duplicate");
    expect(result.failure).toMatchObject({ step: "duplicate_check", code: "duplicate_semantic" });
    expect(llm.prompts.length).toBeGreaterThan(0);
    await handle.disconnect();
  });

  it("lets --force through and remembers the forced article", async () => {
    const { handle, rows } = await store();
    const embeddings = fakeEmbeddings();
    const semantic = indexFor(handle, embeddings);
    await workflowWith(handle, scriptedProvider(...KUBERNETES), semantic).run({
      topic: "Deploying apps on Kubernetes"
    });

    const forced = await workflowWith(
      handle,
      scriptedProvider(...replies("Shipping services to k8s", "Deployment on k8s", "ship-k8s")),
      semantic
    ).run({ topic: "Shipping applications to k8s", force: true });

    expect(forced.status).toBe("published");
    expect(rows("SELECT COUNT(*) AS n FROM embeddings WHERE kind = 'article'")).toEqual([{ n: 2 }]);
    await handle.disconnect();
  });

  it("keeps unrelated topics apart", async () => {
    const { handle } = await store();
    const semantic = indexFor(handle, fakeEmbeddings());
    await workflowWith(handle, scriptedProvider(...KUBERNETES), semantic).run({
      topic: "Deploying apps on Kubernetes"
    });

    const result = await workflowWith(
      handle,
      scriptedProvider(...replies("Baking sourdough bread", "A sourdough loaf guide", "sourdough")),
      semantic
    ).run({ topic: "Baking sourdough at home" });

    expect(result.status).toBe("published");
    await handle.disconnect();
  });

  it("never compares vectors of another embedding model", async () => {
    const { handle } = await store();
    const old = fakeEmbeddings();
    await workflowWith(handle, scriptedProvider(...KUBERNETES), indexFor(handle, old)).run({
      topic: "Deploying apps on Kubernetes"
    });

    const fresh = fakeEmbeddings();
    const changed = indexFor(handle, fresh, "other-model");
    expect(await changed.findSimilar({ text: "How to deploy apps on Kubernetes" })).toBeNull();
    // No vector of the new model exists, so not even the query is embedded.
    expect(fresh.calls).toEqual([]);

    // After a backfill with the new model the stored article is found again.
    expect(await changed.backfill()).toEqual({ model: "fake:other-model", embedded: 1 });
    expect(await changed.backfill()).toEqual({ model: "fake:other-model", embedded: 0 });
    expect(
      await changed.findSimilar({ text: "Shipping applications to k8s: a walkthrough" })
    ).toMatchObject({ score: expect.any(Number) });
    await handle.disconnect();
  });

  it("backfills articles stored before embeddings were on", async () => {
    const { handle } = await store();
    const off = await workflowWith(handle, scriptedProvider(...KUBERNETES)).run({
      topic: "Deploying apps on Kubernetes"
    });
    const embeddings = fakeEmbeddings();
    const semantic = indexFor(handle, embeddings);

    expect(await semantic.backfill()).toEqual({ model: "fake:fake-embed", embedded: 1 });
    expect(embeddings.calls).toEqual([
      ["How to deploy apps on Kubernetes\nA guide to deploying applications on Kubernetes"]
    ]);
    expect(await semantic.findSimilar({ text: "shipping k8s applications guide" })).toMatchObject({
      workflowId: off.workflowId
    });
    await handle.disconnect();
  });

  it("goes on when the embeddings provider fails before generation, and fails duplicate_check", async () => {
    const { handle } = await store();
    const semantic = indexFor(handle, fakeEmbeddings());
    await workflowWith(handle, scriptedProvider(...KUBERNETES), semantic).run({
      topic: "Deploying apps on Kubernetes"
    });
    const broken = createSemanticIndex({
      provider: {
        id: "fake",
        embed: () => Promise.reject(new Error("embeddings down"))
      },
      model: "fake-embed",
      store: handle.embeddings,
      threshold: 0.9
    });

    const llm = scriptedProvider(
      ...replies("Baking sourdough bread", "A sourdough loaf guide", "sourdough")
    );
    await expect(
      workflowWith(handle, llm, broken).run({ topic: "Baking sourdough" })
    ).rejects.toThrow(/duplicate_check step failed: embeddings down/);

    // The topic check let the run go on: the article was generated.
    expect(llm.prompts.length).toBeGreaterThan(0);
    await handle.disconnect();
  });

  it("matches topic candidates and embeds an unchanged one only once", async () => {
    const { handle } = await store();
    const embeddings = fakeEmbeddings();
    const semantic = indexFor(handle, embeddings);
    await workflowWith(handle, scriptedProvider(...KUBERNETES), semantic).run({
      topic: "Deploying apps on Kubernetes"
    });
    embeddings.calls.length = 0;

    const items = [
      { key: "example.com/k8s", text: "Shipping services to k8s: a guide" },
      { key: "example.com/bread", text: "Sourdough baking" }
    ];
    const first = await semantic.matchTopics(items);
    expect(first.get("example.com/k8s")!.score).toBeGreaterThanOrEqual(0.9);
    expect(first.get("example.com/bread")!.score).toBeLessThan(0.5);
    await semantic.matchTopics(items);
    expect(embeddings.calls).toEqual([["Shipping services to k8s: a guide", "Sourdough baking"]]);
    await handle.disconnect();
  });
});

describe("semantic topic scoring", () => {
  const candidate = {
    title: "Shipping services to k8s",
    url: "https://example.com/k8s",
    source: "feed",
    weight: 1
  };
  const now = new Date("2026-01-01T00:00:00Z");

  it("takes points off a candidate close in meaning to a stored article", () => {
    const plain = scoreCandidate(candidate, { now, covered: [] });
    const close = scoreCandidate(candidate, {
      now,
      covered: [],
      semantic: { title: "How to deploy apps on Kubernetes", similarity: 0.95, threshold: 0.9 }
    });
    expect(close.breakdown.overlap).toBe(-57);
    expect(close.score).toBe(Math.max(0, plain.score - 57));
    expect(close.motivation).toContain(
      'semantically similar to "How to deploy apps on Kubernetes"'
    );
  });

  it("ignores a similarity below the threshold", () => {
    const below = scoreCandidate(candidate, {
      now,
      covered: [],
      semantic: { title: "x", similarity: 0.5, threshold: 0.9 }
    });
    expect(below.breakdown.overlap).toBe(0);
  });
});

describe("embeddings plumbing", () => {
  it("computes cosine similarity", () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(cosineSimilarity([1, 0], [1, 0, 0])).toBe(0);
  });

  it("embeds with Ollama's /api/embed", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ model: "nomic-embed-text", embeddings: [[0.1, 0.2]] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await new OllamaProvider({ baseUrl: "http://ollama:11434" }).embed({
      input: ["hello"]
    });
    expect(result.vectors).toEqual([[0.1, 0.2]]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://ollama:11434/api/embed");
    expect(JSON.parse(String(init.body))).toEqual({ model: "nomic-embed-text", input: ["hello"] });
  });

  it("parses embeddings backfill", () => {
    expect(parseCommand(["embeddings", "backfill"])).toMatchObject({
      name: "embeddings",
      action: "backfill"
    });
    expect(() => parseCommand(["embeddings"])).toThrow(/backfill/);
  });
});

describe("embeddings in the application", () => {
  const open = async (extra: Record<string, string>) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-semantic-app-"));
    dirs.push(dir);
    const embeddings = fakeEmbeddings("ollama");
    const app = await createApplication(
      loadEnv({
        OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
        OPENBLOG_MEMORY_DB_PATH: path.join(dir, "memory.db"),
        OPENBLOG_LOG_LEVEL: "fatal",
        OPENBLOG_TAXONOMY_CATEGORIES: "General",
        ...extra
      }),
      {
        llm: scriptedProvider(...KUBERNETES, ...KUBERNETES),
        embeddings: { provider: embeddings.provider, model: "fake-embed" }
      }
    );
    return { app, embeddings };
  };

  it("is off with OPENBLOG_EMBEDDINGS_PROVIDER=none: no index, no embedding call", async () => {
    const { app, embeddings } = await open({ OPENBLOG_EMBEDDINGS_PROVIDER: "none" });
    expect(app.semantic).toBeUndefined();
    // Whatever the outcome (the default quality gate is strict), no vector is asked for.
    await app.workflow.run({ topic: "Deploying apps on Kubernetes" }).catch(() => undefined);
    expect(embeddings.calls).toEqual([]);
    await app.dispose();
  });

  it("defaults to the local model, and runs without semantic checks when it is missing", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-semantic-local-"));
    dirs.push(dir);
    const app = await createApplication(
      loadEnv({
        OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
        OPENBLOG_MEMORY_DB_PATH: path.join(dir, "memory.db"),
        OPENBLOG_LOG_LEVEL: "fatal",
        OPENBLOG_EMBEDDINGS_MODEL_DIR: path.join(dir, "no-model")
      }),
      { llm: scriptedProvider("x") }
    );
    expect(app.config.OPENBLOG_EMBEDDINGS_PROVIDER).toBe("local");
    expect(app.semantic).toBeUndefined();
    await app.dispose();
  });

  it("wires the provider and threshold of the settings", async () => {
    const { app } = await open({
      OPENBLOG_EMBEDDINGS_PROVIDER: "ollama",
      OPENBLOG_DUPLICATE_SEMANTIC_THRESHOLD: "0.8"
    });
    expect(app.semantic).toMatchObject({ model: "ollama:fake-embed", threshold: 0.8 });
    await app.dispose();
  });

  it("rejects a threshold outside (0, 1]", () => {
    expect(() => loadEnv({ OPENBLOG_DUPLICATE_SEMANTIC_THRESHOLD: "1.5" })).toThrow();
    expect(() => loadEnv({ OPENBLOG_EMBEDDINGS_PROVIDER: "pinecone" })).toThrow();
  });
});
