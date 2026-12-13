import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApplication, type Application } from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";
import { CLOUDFLARE_FLUX_COST_USD } from "../../packages/images/src";
import type { ContentFetcher } from "../../packages/research/src";
import { goodArticle } from "../fixtures/articles";
import { stubWordPress, WORDPRESS_ENDPOINT } from "../mocks/fake-wordpress";
import { routedProvider } from "../mocks/routed-provider";

const fixture = (name: string) =>
  fs.readFileSync(path.resolve(__dirname, "../fixtures/images", name), "utf8");
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const silent = { info() {}, warn() {}, error() {}, debug() {} };

const seo = JSON.stringify({
  title: "Caching made simple",
  metaDescription: "How to cache well.",
  slug: "caching-made-simple",
  h1: "Caching",
  headings: [{ level: "H2", text: "Why caching matters" }]
});
const llm = () =>
  routedProvider({
    planner: [
      JSON.stringify([
        "Why caching matters",
        "Choosing a cache strategy",
        "Invalidation in practice"
      ])
    ],
    writer: [goodArticle],
    editor: [JSON.stringify({ editedText: goodArticle, changesSummary: "tidied" })],
    seo: [seo],
    classification: [JSON.stringify({ category: "News", tags: ["ai"] })],
    // The brief, then the alt text of the photo that was chosen.
    cover: [
      JSON.stringify({
        query: "coffee cup desk",
        prompt: "Editorial photograph of a coffee cup on a desk, no text.",
        alt: "Una tazza di caffè su una scrivania"
      }),
      JSON.stringify({ alt: "Tazza di caffè su una scrivania di legno" })
    ]
  });

/** Image files: what the SSRF-safe fetcher downloads. */
const imageFetcher = (downloads: string[]): ContentFetcher => ({
  async fetch({ url, binary }) {
    downloads.push(url);
    if (!binary) throw new Error(`Unexpected page fetch: ${url}`);
    return {
      url,
      finalUrl: url,
      status: 200,
      contentType: "image/jpeg",
      size: JPEG.length,
      body: "",
      bytes: JPEG
    };
  }
});

describe("cover images end to end (ADR-066)", () => {
  let dir: string;
  let app: Application | undefined;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-covers-"));
  });

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
    vi.unstubAllGlobals();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function start(
    env: Record<string, string>,
    http: (url: string, init?: RequestInit) => Promise<Response>
  ) {
    const provider = llm();
    const downloads: string[] = [];
    app = await createApplication(
      loadEnv({
        OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
        OPENBLOG_MEMORY_DB_PATH: path.join(dir, "memory.db"),
        OPENBLOG_TAXONOMY_CATEGORIES: "News",
        OPENBLOG_TAXONOMY_TAGS: "ai",
        OPENBLOG_PUBLICATION_POLICY: "publish_if_gate_passes",
        OPENBLOG_CONTENT_LANGUAGE: "it",
        OPENBLOG_LOG_LEVEL: "fatal",
        ...env
      }),
      { llm: provider as never, logger: silent, fetcher: imageFetcher(downloads), imageHttp: http }
    );
    return { app, provider, downloads };
  }

  const openverseOnly = vi.fn(async (url: string) =>
    url.startsWith("https://api.openverse.org/v1/images/")
      ? new Response(fixture("openverse.json"), { status: 200 })
      : new Response("unexpected", { status: 500 })
  );

  it("with nothing configured, publishes an Openverse photo with its credit, alt text and license", async () => {
    const { app, provider, downloads } = await start({}, openverseOnly);

    const result = await app.workflow.run({ topic: "Caching" });

    expect(result.status).toBe("published");
    // The photo with an allowed license (CC BY), never the by-nc one listed first.
    expect(downloads).toEqual(["https://live.staticflickr.com/2/coffee.jpg"]);
    const out = path.join(dir, "out");
    expect(fs.readFileSync(path.join(out, "caching-made-simple.jpg"))).toEqual(Buffer.from(JPEG));
    const markdown = fs.readFileSync(path.join(out, "caching-made-simple.md"), "utf8");
    expect(markdown).toContain("image: caching-made-simple.jpg");
    expect(markdown).toContain("image_alt: Tazza di caffè su una scrivania di legno");
    // The credit line in the blog's language, in the article itself.
    expect(markdown).toContain(
      "_Immagine di copertina: [Coffee cup on a wooden desk](https://www.flickr.com/photos/b/2) di [Jane Doe](https://www.flickr.com/photos/b), [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/) via [Openverse](https://openverse.org)._"
    );
    // The alt text was asked in Italian, about the chosen photo.
    const altPrompt = provider.prompts.filter((entry) => entry.agent === "cover")[1]!.prompt;
    expect(altPrompt).toContain("in Italian");
    expect(altPrompt).toContain("Coffee cup on a wooden desk");

    // Choice, license and source are stored with the run.
    const view = await app.getRunArticle(result.workflowId!);
    expect(view!.cover).toMatchObject({
      kind: "stock",
      source: "openverse",
      license: "by",
      licenseLabel: "CC BY 2.0",
      creator: "Jane Doe",
      query: "coffee cup desk",
      stored: true,
      costUsd: 0
    });
    expect(view!.cover).not.toHaveProperty("file");
    const run = await app.getRun(result.workflowId!);
    expect(run!.steps.map((entry) => entry.step)).toContain("cover_image");
  });

  it("with Cloudflare configured and strategy `ai`, uses a generated image and counts its cost", async () => {
    const http = vi.fn(async (url: string) =>
      url.startsWith("https://api.cloudflare.com/")
        ? new Response(fixture("cloudflare.json"), { status: 200 })
        : new Response("unexpected", { status: 500 })
    );
    const { app, downloads } = await start(
      {
        OPENBLOG_IMAGE_STRATEGY: "ai",
        OPENBLOG_CLOUDFLARE_ACCOUNT_ID: "acct",
        OPENBLOG_CLOUDFLARE_API_TOKEN: "cf-token"
      },
      http
    );

    const result = await app.workflow.run({ topic: "Caching" });

    expect(result.status).toBe("published");
    expect(http).toHaveBeenCalledTimes(1);
    expect(downloads).toEqual([]);
    const markdown = fs.readFileSync(path.join(dir, "out", "caching-made-simple.md"), "utf8");
    expect(markdown).toContain("image: caching-made-simple.jpg");
    expect(markdown).toContain("image_alt: Una tazza di caffè su una scrivania");
    expect(markdown).toContain(
      "_Immagine di copertina generata con l'intelligenza artificiale (@cf/black-forest-labs/flux-1-schnell)._"
    );
    const view = await app.getRunArticle(result.workflowId!);
    expect(view!.cover).toMatchObject({ kind: "generated", source: "cloudflare", license: null });
    const step = (await app.getRun(result.workflowId!))!.steps.find(
      (entry) => entry.step === "cover_image"
    )!;
    // The brief's model call and the image.
    expect(step.usage).toMatchObject({ calls: 2 });
    expect(step.usage!.costUsd).toBeCloseTo(CLOUDFLARE_FLUX_COST_USD);
  });

  it("on WordPress, the photo becomes the post's featured image", async () => {
    const wordpress = stubWordPress();
    const { app } = await start(
      {
        OPENBLOG_DEFAULT_PUBLISHER: "wordpress",
        OPENBLOG_WORDPRESS_ENDPOINT: WORDPRESS_ENDPOINT,
        OPENBLOG_WORDPRESS_USERNAME: "editor",
        OPENBLOG_WORDPRESS_APPLICATION_PASSWORD: "app password"
      },
      openverseOnly
    );

    const result = await app.workflow.run({ topic: "Caching" });

    expect(result.status).toBe("published");
    expect(wordpress.media).toEqual([
      expect.objectContaining({
        fileName: "caching-made-simple.jpg",
        alt_text: "Tazza di caffè su una scrivania di legno"
      })
    ]);
    expect(wordpress.posts[0]!.featured_media).toBe(wordpress.media[0]!.id);
  });

  it("a failing image search never stops the article", async () => {
    const { app } = await start({}, async () => new Response("down", { status: 503 }));

    const result = await app.workflow.run({ topic: "Caching" });

    expect(result.status).toBe("published");
    const markdown = fs.readFileSync(path.join(dir, "out", "caching-made-simple.md"), "utf8");
    expect(markdown).not.toContain("image:");
    expect((await app.getRunArticle(result.workflowId!))!.cover).toBeNull();
  });
});
