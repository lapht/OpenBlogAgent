import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { selectRelatedArticles, type PublishedArticle } from "../../packages/agents/src";
import {
  createSemanticIndex,
  createSitePostService,
  internalLinksMax
} from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";
import { logger } from "../../packages/logger/src";
import { GhostPublisher, WordPressPublisher } from "../../packages/publishers/src";
import { createSQLiteMemoryService } from "../../packages/storage/src";
import { fakeEmbeddings } from "../mocks/fake-embeddings";
import { GHOST_ADMIN_KEY, GHOST_SITE, stubGhost } from "../mocks/fake-ghost";
import { stubWordPress, WORDPRESS_ENDPOINT } from "../mocks/fake-wordpress";

const silent = { info() {}, warn() {}, error() {}, debug() {} };

const article = (overrides: Partial<PublishedArticle>): PublishedArticle => ({
  workflowId: null,
  title: "Untitled",
  slug: null,
  category: null,
  tags: [],
  url: "https://blog.test/x/",
  ...overrides
});

describe("related articles ranked by meaning (ADR-065)", () => {
  const query = { topic: "Deploying applications to Kubernetes" };
  const articles = [
    article({ title: "Kubernetes basics", url: "https://blog.test/basics/" }),
    article({ title: "Shipping services on k8s", url: "https://blog.test/shipping/" }),
    article({ title: "Sourdough for beginners", url: "https://blog.test/sourdough/" }),
    article({ title: "Notes on deploying with Kubernetes", url: "https://blog.test/notes/" })
  ];

  it("offers a paraphrase that shares no word, and drops what is not close enough", () => {
    const links = selectRelatedArticles(query, articles, 5, {
      similarity: [0.6, 0.9, 0.2, 0.6],
      minSimilarity: 0.5
    });
    // Closest first; the two at 0.6 are a tie broken by shared words (two against one).
    expect(links.map((link) => link.url)).toEqual([
      "https://blog.test/shipping/",
      "https://blog.test/notes/",
      "https://blog.test/basics/"
    ]);
    // By words alone the paraphrase is missed.
    expect(selectRelatedArticles(query, articles, 5).map((link) => link.url)).not.toContain(
      "https://blog.test/shipping/"
    );
  });

  it("keeps the maximum, and returns posts of the blog without a run id", () => {
    const links = selectRelatedArticles(query, articles, 1, {
      similarity: [0.9, 0.95, 0, 0],
      minSimilarity: 0.5
    });
    expect(links).toEqual([
      { workflowId: null, title: "Shipping services on k8s", url: "https://blog.test/shipping/" }
    ]);
  });

  it("is on by default with the autopilot only, and the setting wins", () => {
    const config = (env: Record<string, string>) => internalLinksMax(loadEnv(env));
    expect(config({})).toBe(0);
    expect(config({ OPENBLOG_AUTOPILOT: "true" })).toBe(3);
    expect(config({ OPENBLOG_AUTOPILOT: "true", OPENBLOG_INTERNAL_LINKS_MAX: "0" })).toBe(0);
    expect(config({ OPENBLOG_INTERNAL_LINKS_MAX: "5" })).toBe(5);
  });
});

describe("the blog's live posts, read from the publisher", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("WordPress: every published post, page by page, as plain text", async () => {
    const wordpress = stubWordPress();
    for (let id = 1; id <= 150; id += 1) {
      wordpress.posts.push({
        id,
        slug: `post-${id}`,
        status: "publish",
        link: `https://blog.test/post-${id}/`,
        title: id === 1 ? "R&amp;D <em>notes</em>" : `Post ${id}`,
        excerpt: id === 1 ? "Short &amp; sweet." : undefined
      });
    }
    wordpress.posts.push({
      id: 999,
      slug: "draft",
      status: "draft",
      link: "https://blog.test/?p=999",
      title: "A draft"
    });
    const publisher = new WordPressPublisher(
      { endpoint: WORDPRESS_ENDPOINT, username: "u", applicationPassword: "p" },
      logger,
      { list: async () => [], resolve: async () => ({ id: 1, name: "News" }) },
      { list: async () => [], resolveMany: async () => [] }
    );

    const posts = await publisher.listLivePosts();

    expect(posts).toHaveLength(150);
    expect(posts[0]).toEqual({
      id: "1",
      url: "https://blog.test/post-1/",
      title: "R&D notes",
      slug: "post-1",
      excerpt: "Short & sweet.",
      publishedAt: "2026-01-01T00:00:00Z"
    });
    expect(posts.some((post) => post.title === "A draft")).toBe(false);
    const reads = wordpress.requests.filter((request) => request.method === "GET");
    expect(reads).toHaveLength(2);
    expect(reads[0]!.url).toContain("status=publish");
    expect(wordpress.writes()).toHaveLength(0);
  });

  it("Ghost: the published posts through the Admin API", async () => {
    const ghost = stubGhost();
    ghost.posts.push(
      {
        id: "a",
        slug: "live",
        status: "published",
        url: `${GHOST_SITE}/live/`,
        title: "Live post",
        updated_at: "2026-01-01T00:00:00.000Z",
        html: "",
        tags: [],
        custom_excerpt: "An excerpt",
        published_at: "2026-01-02T00:00:00.000Z"
      },
      {
        id: "b",
        slug: "draft",
        status: "draft",
        url: `${GHOST_SITE}/p/draft/`,
        title: "Draft post",
        updated_at: "2026-01-01T00:00:00.000Z",
        html: "",
        tags: []
      }
    );
    const publisher = new GhostPublisher({ endpoint: GHOST_SITE, apiKey: GHOST_ADMIN_KEY }, logger);

    expect(await publisher.listLivePosts()).toEqual([
      {
        id: "a",
        url: `${GHOST_SITE}/live/`,
        title: "Live post",
        slug: "live",
        excerpt: "An excerpt",
        publishedAt: "2026-01-02T00:00:00.000Z"
      }
    ]);
  });
});

describe("stored posts of the blog", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  const open = async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-site-"));
    return createSQLiteMemoryService({ filePath: path.join(dir, "memory.db") });
  };

  it("a read replaces the list, a failed one keeps it, and a post taken down is no longer linkable", async () => {
    const handle = await open();
    const lists = [
      [
        {
          id: "1",
          url: "https://blog.test/one/",
          title: "One",
          slug: "one",
          excerpt: null,
          publishedAt: null
        },
        {
          id: "2",
          url: "https://blog.test/two/",
          title: "Two",
          slug: "two",
          excerpt: "x",
          publishedAt: null
        }
      ],
      new Error("WordPress is down"),
      [
        {
          id: "2",
          url: "https://blog.test/two/",
          title: "Two",
          slug: "two",
          excerpt: "x",
          publishedAt: null
        }
      ]
    ];
    let now = Date.parse("2026-12-01T00:00:00Z");
    const service = createSitePostService({
      publisherId: "wordpress",
      store: handle.sitePosts,
      async listLivePosts() {
        const next = lists.shift()!;
        if (next instanceof Error) throw next;
        return next;
      },
      logger: silent,
      clock: () => new Date(now)
    });

    expect(await service.ensure()).toMatchObject({ status: "synced", posts: 2 });
    // Within a day nothing is read again.
    now += 3_600_000;
    expect(await service.ensure()).toBeNull();
    now += 24 * 3_600_000;
    expect(await service.ensure()).toMatchObject({ status: "failed", posts: 2 });
    expect(service.status().lastSync).toMatchObject({ error: "WordPress is down", posts: 2 });
    expect(await service.sync()).toMatchObject({ status: "synced", posts: 1 });

    const linkable = await handle.memoryService.listPublishedArticles({ publisherId: "wordpress" });
    expect(linkable).toEqual([
      expect.objectContaining({
        workflowId: null,
        title: "Two",
        url: "https://blog.test/two/",
        summary: "x"
      })
    ]);
    expect(await handle.memoryService.listPublishedArticles({ publisherId: "ghost" })).toEqual([]);
    await handle.disconnect();
  });

  it("a publisher that cannot list posts changes nothing", async () => {
    const handle = await open();
    const service = createSitePostService({
      publisherId: "markdown",
      store: handle.sitePosts,
      listLivePosts: async () => null,
      logger: silent
    });
    expect(await service.sync()).toEqual({
      status: "unsupported",
      publisherId: "markdown",
      posts: 0
    });
    expect(service.status().lastSync).toBeNull();
    await handle.disconnect();
  });

  it("vectors of the blog's posts are stored once and reused while their text is unchanged", async () => {
    const handle = await open();
    const embeddings = fakeEmbeddings();
    const index = createSemanticIndex({
      provider: embeddings.provider,
      model: "fake-embed",
      store: handle.embeddings,
      threshold: 0.9
    });
    const candidates = [
      { kind: "post" as const, key: "https://blog.test/k8s/", text: "Shipping services on k8s" },
      { kind: "post" as const, key: "https://blog.test/bread/", text: "Sourdough loaf" }
    ];

    const [close, far] = await index.relatedness({
      text: "Deploying applications to Kubernetes",
      candidates
    });
    expect(close).toBeGreaterThan(0.9);
    expect(far).toBeLessThan(0.2);

    await index.relatedness({ text: "Another topic entirely", candidates });
    // The second call embeds only the new query: the posts' vectors came from the store.
    expect(embeddings.calls.at(-1)).toEqual(["Another topic entirely"]);
    await handle.disconnect();
  });
});
