import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseCommand } from "../../apps/cli/src/args";
import { buildServer } from "../../apps/server/src/app";
import { createApplication, type Application } from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";
import { fakeFetcher, fakeProvider } from "../mocks/autopilot-fakes";
import { fakeEmbeddings } from "../mocks/fake-embeddings";
import { stubWordPress, WORDPRESS_ENDPOINT } from "../mocks/fake-wordpress";

const FEED = "https://news.example.com/feed.xml";
const RSS = `<?xml version="1.0"?>
<rss version="2.0"><channel><title>News</title>
<item>
  <title>Deploying applications to Kubernetes</title>
  <link>https://news.example.com/kubernetes-deploys</link>
  <description>Rolling updates, probes and rollbacks for production clusters.</description>
  <pubDate>Sun, 06 Dec 2026 08:00:00 GMT</pubDate>
</item>
</channel></rss>`;

/** The blog as it was before OpenBlogAgent: two live posts and a draft. */
const PARAPHRASE = "https://blog.test/shipping-services-on-k8s/";
const UNRELATED = "https://blog.test/sourdough-for-beginners/";
const DRAFT = "https://blog.test/?p=12";

describe("semantic internal links in autopilot (ADR-065)", () => {
  let dir: string;
  let app: Application | undefined;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-semantic-links-"));
  });

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
    vi.unstubAllGlobals();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("reads the blog's older posts and links the one related in meaning, without a word in common", async () => {
    const wordpress = stubWordPress();
    wordpress.posts.push(
      {
        id: 10,
        slug: "shipping-services-on-k8s",
        status: "publish",
        link: PARAPHRASE,
        title: "Shipping services on k8s"
      },
      {
        id: 11,
        slug: "sourdough-for-beginners",
        status: "publish",
        link: UNRELATED,
        title: "Sourdough for beginners"
      },
      {
        id: 12,
        slug: "kubernetes-deploy-draft",
        status: "draft",
        link: DRAFT,
        title: "Deploying apps on Kubernetes (draft)"
      }
    );
    fs.writeFileSync(
      path.join(dir, "sources.yaml"),
      `sources:\n  - name: News\n    type: feed\n    url: ${FEED}\n`
    );
    const provider = fakeProvider();
    const embeddings = fakeEmbeddings();
    app = await createApplication(
      loadEnv({
        OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
        OPENBLOG_MEMORY_DB_PATH: path.join(dir, "memory.db"),
        OPENBLOG_LOG_LEVEL: "fatal",
        OPENBLOG_TAXONOMY_CATEGORIES: "News",
        OPENBLOG_RESEARCH_SOURCES_FILE: path.join(dir, "sources.yaml"),
        OPENBLOG_RESEARCH_AUTO_SOURCES: "false",
        OPENBLOG_EMBEDDINGS_PROVIDER: "ollama",
        OPENBLOG_QUALITY_MIN_WORDS: "1",
        OPENBLOG_QUALITY_MIN_H2: "0",
        OPENBLOG_QUALITY_MIN_OUTLINE_COVERAGE: "0",
        OPENBLOG_QUALITY_MIN_EDIT_RATIO: "0.0001",
        OPENBLOG_QUALITY_MAX_EDIT_RATIO: "10000",
        OPENBLOG_QUALITY_MAX_ATTEMPTS: "0",
        OPENBLOG_PUBLICATION_POLICY: "publish_if_gate_passes",
        OPENBLOG_AUTOPILOT: "true",
        OPENBLOG_DEFAULT_PUBLISHER: "wordpress",
        OPENBLOG_WORDPRESS_ENDPOINT: WORDPRESS_ENDPOINT,
        OPENBLOG_WORDPRESS_USERNAME: "editor",
        OPENBLOG_WORDPRESS_APPLICATION_PASSWORD: "app password",
        OPENBLOG_TAXONOMY_PROVIDER: "static"
      }),
      {
        fetcher: fakeFetcher((url) =>
          url === FEED
            ? { status: 200, body: RSS }
            : // The live post, for the autopilot's check after publishing.
              url.startsWith("https://blog.test/")
              ? { status: 200, body: "<h1>Title number 1</h1>" }
              : undefined
        ),
        llm: provider as never,
        embeddings: { provider: embeddings.provider, model: "fake-embed" },
        clock: () => new Date("2026-12-07T10:00:00Z"),
        autopilotGuard: { verifyDelaysMs: [0], sleep: async () => {} }
      }
    );

    const outcome = await app.scheduler!.runOnce({ collect: true });

    expect(outcome).toMatchObject({ status: "ran", runStatus: "published" });
    // The scheduler read the blog first: the live posts only.
    expect(app.sitePosts!.status()).toMatchObject({ publisherId: "wordpress", posts: 2 });

    // Links are on with the autopilot (no setting), and the paraphrase is the one offered.
    const db = new Database(path.join(dir, "memory.db"), { readonly: true });
    const row = db
      .prepare("SELECT output_json FROM workflow_steps WHERE step = 'find_links'")
      .get() as { output_json: string } | undefined;
    db.close();
    expect(JSON.parse(row!.output_json).internalLinks).toEqual([
      { workflowId: null, title: "Shipping services on k8s", url: PARAPHRASE }
    ]);

    // The article went live on WordPress with the link; nothing points to the draft or the unrelated post.
    const created = wordpress
      .writes()
      .find((request) => request.method === "POST" && request.url.endsWith("/posts"));
    const content = String(created!.body!.content);
    expect(content).toContain(PARAPHRASE);
    expect(content).not.toContain(UNRELATED);
    expect(content).not.toContain(DRAFT);

    // The posts can be read again on demand, and listed, through the API (and the CLI).
    wordpress.posts.find((post) => post.id === 11)!.status = "draft";
    const server = await buildServer({
      application: app,
      apiKey: "k".repeat(32),
      dashboardRoot: false
    });
    const auth = { authorization: `Bearer ${"k".repeat(32)}` };
    const sync = await server.inject({ method: "POST", url: "/site/sync", headers: auth });
    // The article just published is live too; the post set back to draft is gone.
    expect(sync.json()).toMatchObject({ status: "synced", publisherId: "wordpress", posts: 2 });
    const listed = (
      await server.inject({ method: "GET", url: "/site/posts", headers: auth })
    ).json();
    expect(listed.items.map((post: { url: string }) => post.url)).not.toContain(UNRELATED);
    expect(listed.lastSync).toMatchObject({ posts: 2, error: null });
    expect((await server.inject({ method: "GET", url: "/site/posts" })).statusCode).toBe(401);
    await server.close();
    expect(parseCommand(["site", "sync"])).toMatchObject({ name: "site", action: "sync" });
  }, 30_000);
});
