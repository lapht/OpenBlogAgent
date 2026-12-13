import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { coverCredit, finishArticle } from "../../packages/agents/src";
import {
  CLOUDFLARE_FLUX_COST_USD,
  createCloudflareGenerator,
  createOpenAIImageGenerator,
  createOpenverseSource,
  createPexelsSource,
  createUnsplashSource,
  findCover,
  licenseAllowed,
  licenseLabel,
  wordRelevance,
  type StockImageSource
} from "../../packages/images/src";
import { logger } from "../../packages/logger/src";
import {
  GhostPublisher,
  MarkdownPublisher,
  WordPressPublisher,
  type PublishArticle
} from "../../packages/publishers/src";
import { SafeContentFetcher } from "../../packages/research/src";
import { GHOST_ADMIN_KEY, GHOST_SITE, stubGhost } from "../mocks/fake-ghost";
import { stubWordPress, WORDPRESS_ENDPOINT } from "../mocks/fake-wordpress";

const fixture = (name: string) =>
  fs.readFileSync(path.resolve(__dirname, "../fixtures/images", name), "utf8");
/** The first bytes of a JPEG: enough for the type check. */
export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);

/** `fetch` answering one recorded body per URL prefix; records every request. */
function recorded(routes: Record<string, string | ((init?: RequestInit) => Response)>) {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const http = vi.fn(async (url: string, init?: RequestInit) => {
    requests.push({ url, init });
    const route = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
    if (!route) return new Response("not found", { status: 404 });
    return typeof route[1] === "function"
      ? route[1](init)
      : new Response(route[1], { status: 200, headers: { "content-type": "application/json" } });
  });
  return { http, requests };
}

describe("licenses (ADR-066)", () => {
  it("allows commercial use and modification by default, and names each license", () => {
    for (const ok of ["cc0", "pdm", "by", "by-sa", "pexels", "unsplash"]) {
      expect(licenseAllowed(ok, "commercial-modification")).toBe(true);
    }
    for (const no of ["by-nd", "by-nc", "by-nc-sa", "by-nc-nd", "sampling+", "unknown"]) {
      expect(licenseAllowed(no, "commercial-modification")).toBe(false);
    }
    expect(licenseAllowed("by-nd", "commercial")).toBe(true);
    expect(licenseAllowed("by-nc", "commercial")).toBe(false);
    expect(licenseAllowed("by-nc", "any")).toBe(true);
    expect(licenseLabel("by", "2.0")).toBe("CC BY 2.0");
    expect(licenseLabel("cc0", "1.0")).toBe("CC0 1.0");
    expect(licenseLabel("pexels")).toBe("Pexels License");
  });
});

describe("stock sources against recorded answers", () => {
  it("Openverse: no key, commercial licenses asked for, and an incompatible one dropped anyway", async () => {
    const { http, requests } = recorded({
      "https://api.openverse.org/": fixture("openverse.json")
    });
    const images = await createOpenverseSource({
      licenses: "commercial-modification",
      http
    }).search("coffee cup desk");

    const url = new URL(requests[0]!.url);
    expect(url.searchParams.get("q")).toBe("coffee cup desk");
    expect(url.searchParams.get("license_type")).toBe("commercial,modification");
    expect(requests[0]!.init?.headers).not.toHaveProperty("Authorization");
    // The by-nc image the API returned is never offered.
    expect(images.map((image) => image.id)).toEqual(["f5b1c8a0-coffee", "mountain"]);
    expect(images[0]).toMatchObject({
      source: "openverse",
      title: "Coffee cup on a wooden desk",
      creator: "Jane Doe",
      license: "by",
      licenseVersion: "2.0",
      pageUrl: "https://www.flickr.com/photos/b/2",
      tags: ["coffee", "cup", "wood"],
      hotlinkOnly: false
    });
  });

  it("Pexels: the key in the Authorization header, the Pexels License", async () => {
    const { http, requests } = recorded({ "https://api.pexels.com/": fixture("pexels.json") });
    const [photo] = await createPexelsSource({ apiKey: "pexels-key", http }).search("coffee");

    expect(requests[0]!.init?.headers).toMatchObject({ Authorization: "pexels-key" });
    expect(photo).toMatchObject({
      source: "pexels",
      creator: "Pixabay",
      license: "pexels",
      licenseUrl: "https://www.pexels.com/license/",
      title: "White ceramic coffee cup on a wooden table"
    });
  });

  it("Unsplash: hotlinked, with referral links, and each use reported", async () => {
    const { http, requests } = recorded({
      "https://api.unsplash.com/search/": fixture("unsplash.json"),
      "https://api.unsplash.com/photos/": "{}"
    });
    const source = createUnsplashSource({ accessKey: "unsplash-key", http });
    const [photo] = await source.search("coffee");

    expect(requests[0]!.init?.headers).toMatchObject({ Authorization: "Client-ID unsplash-key" });
    expect(photo).toMatchObject({
      hotlinkOnly: true,
      url: "https://images.unsplash.com/photo-1?ixid=x&w=1080",
      creator: "Jeff Sheldon",
      creatorUrl: "https://unsplash.com/@ugmonk?utm_source=openblogagent&utm_medium=referral"
    });
    await source.markUsed!(photo!);
    expect(requests[1]!.url).toBe("https://api.unsplash.com/photos/eOLpJytrbsQ/download?ixid=x");
  });

  it("Cloudflare Workers AI: FLUX.1 schnell, the image decoded and its cost estimated", async () => {
    const { http, requests } = recorded({
      "https://api.cloudflare.com/": fixture("cloudflare.json")
    });
    const generated = await createCloudflareGenerator({
      accountId: "acct",
      apiToken: "cf-token",
      http
    }).generate("A coffee cup, no text.");

    expect(requests[0]!.url).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/black-forest-labs/flux-1-schnell"
    );
    expect(requests[0]!.init?.headers).toMatchObject({ Authorization: "Bearer cf-token" });
    expect(JSON.parse(String(requests[0]!.init?.body))).toEqual({
      prompt: "A coffee cup, no text.",
      steps: 4
    });
    expect(generated.contentType).toBe("image/jpeg");
    expect(generated.costUsd).toBeCloseTo(CLOUDFLARE_FLUX_COST_USD);
    expect(CLOUDFLARE_FLUX_COST_USD).toBeLessThan(0.001);
  });

  it("an OpenAI-compatible images API: base64 answer, configured cost", async () => {
    const b64 = Buffer.from(JPEG).toString("base64");
    const { http, requests } = recorded({
      "https://images.example/v1/images/generations": JSON.stringify({ data: [{ b64_json: b64 }] })
    });
    const generated = await createOpenAIImageGenerator({
      baseUrl: "https://images.example/v1/",
      model: "img-1",
      apiKey: "k",
      costUsd: 0.04,
      http
    }).generate("prompt");
    expect(JSON.parse(String(requests[0]!.init?.body))).toMatchObject({ model: "img-1", n: 1 });
    expect(generated).toMatchObject({ contentType: "image/jpeg", costUsd: 0.04, model: "img-1" });
  });
});

describe("choosing a cover", () => {
  const openverse = (
    http = recorded({ "https://api.openverse.org/": fixture("openverse.json") }).http
  ) => createOpenverseSource({ licenses: "commercial-modification", http });
  const request = { query: "coffee cup desk", prompt: "A coffee cup", subject: "coffee cup desk" };
  const generator = {
    id: "cloudflare" as const,
    model: "flux",
    generate: vi.fn(async () => ({
      bytes: JPEG,
      contentType: "image/jpeg",
      model: "flux",
      costUsd: 0.001
    }))
  };
  const base = {
    download: async () => ({ bytes: JPEG, contentType: "image/jpeg" }),
    scorer: wordRelevance,
    minRelevance: 0.3,
    allowHotlink: true
  };

  it("takes the most relevant photo with an allowed license and downloads it", async () => {
    const choice = await findCover(request, {
      ...base,
      strategy: "stock-then-ai",
      sources: [openverse()],
      generator
    });
    expect(choice).toMatchObject({ kind: "stock", image: { id: "f5b1c8a0-coffee" } });
    expect(generator.generate).not.toHaveBeenCalled();
  });

  it("generates an image when no photo is relevant enough (stock-then-ai), never with `stock`", async () => {
    const unrelated = { ...request, query: "quantum computing", subject: "quantum computing" };
    expect(
      await findCover(unrelated, { ...base, strategy: "stock", sources: [openverse()], generator })
    ).toBeNull();
    expect(
      await findCover(unrelated, {
        ...base,
        strategy: "stock-then-ai",
        sources: [openverse()],
        generator
      })
    ).toMatchObject({ kind: "generated", generator: "cloudflare" });
  });

  it("`ai` searches no photo; a failing source, a bad file or a failing model are skipped", async () => {
    const failing: StockImageSource = {
      id: "pexels",
      search: async () => {
        throw new Error("Pexels is down");
      }
    };
    const search = vi.fn();
    const ai = await findCover(request, {
      ...base,
      strategy: "ai",
      sources: [{ id: "openverse", search }],
      generator
    });
    expect(ai).toMatchObject({ kind: "generated" });
    expect(search).not.toHaveBeenCalled();

    // Pexels fails, the first Openverse file is not an image: the next one is taken.
    let downloads = 0;
    const choice = await findCover(
      { ...request, query: "coffee cup lake", subject: "coffee cup lake" },
      {
        ...base,
        strategy: "stock",
        sources: [failing, openverse()],
        minRelevance: 0.3,
        download: async () => {
          downloads += 1;
          return downloads === 1
            ? { bytes: new TextEncoder().encode("<html>"), contentType: "image/jpeg" }
            : { bytes: JPEG, contentType: "image/jpeg" };
        }
      }
    );
    expect(choice).toMatchObject({ kind: "stock", image: { id: "mountain" } });

    const broken = { ...generator, generate: async () => Promise.reject(new Error("quota")) };
    expect(
      await findCover(request, { ...base, strategy: "ai", sources: [], generator: broken })
    ).toBeNull();
  });

  it("an image that may only be hotlinked is not chosen for a target that needs a copy", async () => {
    const http = recorded({
      "https://api.unsplash.com/search/": fixture("unsplash.json"),
      "https://api.unsplash.com/photos/": "{}"
    }).http;
    const unsplash = createUnsplashSource({ accessKey: "k", http });
    const options = { ...base, strategy: "stock" as const, sources: [unsplash] };
    const coffee = { ...request, subject: "coffee cup table" };
    expect(await findCover(coffee, { ...options, allowHotlink: false })).toBeNull();
    expect(await findCover(coffee, options)).toMatchObject({ kind: "stock", bytes: null });
  });
});

describe("the credit line", () => {
  const credit = {
    kind: "stock" as const,
    title: "Coffee cup on a wooden desk",
    pageUrl: "https://www.flickr.com/photos/b/2",
    creator: "Jane_Doe",
    creatorUrl: "https://www.flickr.com/photos/b",
    license: "CC BY 2.0",
    licenseUrl: "https://creativecommons.org/licenses/by/2.0/",
    site: "Openverse",
    siteUrl: "https://openverse.org"
  };

  it("names title, author, license and site with their links, in the blog's language", () => {
    expect(coverCredit(credit, "en")).toBe(
      "_Cover image: [Coffee cup on a wooden desk](https://www.flickr.com/photos/b/2) by [Jane\\_Doe](https://www.flickr.com/photos/b), [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/) via [Openverse](https://openverse.org)._"
    );
    expect(coverCredit(credit, "it")).toContain("_Immagine di copertina: [Coffee cup");
    expect(coverCredit(credit, "it")).toContain(" di [Jane\\_Doe]");
    expect(coverCredit({ kind: "generated", model: "flux-1-schnell" }, "de")).toBe(
      "_Titelbild mit künstlicher Intelligenz erzeugt (flux-1-schnell)._"
    );
    expect(coverCredit(credit, "en", { italic: false })).not.toMatch(/^_/);
  });

  it("comes first after the article, before the sources and the AI note", () => {
    const finished = finishArticle("Body.", {
      language: "en",
      cover: credit,
      sources: [{ url: "https://a.example/x" }],
      aiNote: {}
    });
    const order = ["Cover image:", "## Sources", "artificial intelligence"].map((part) =>
      finished.indexOf(part)
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(0);
  });
});

describe("the cover on each publisher", () => {
  let dir: string;
  const setup = () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-cover-"));
    const file = path.join(dir, "w1.jpg");
    fs.writeFileSync(file, JPEG);
    return file;
  };
  const article = (cover: PublishArticle["cover"]): PublishArticle => ({
    title: "Coffee",
    slug: "coffee",
    summary: "About coffee",
    content: "Body",
    createdAt: "2026-12-13T10:00:00.000Z",
    updatedAt: "2026-12-13T10:00:00.000Z",
    tags: ["ai"],
    category: "News",
    author: "OpenBlogAgent",
    language: "en",
    status: "publish",
    cover
  });
  const caption = "Cover image: [Coffee](https://www.flickr.com/photos/b/2) by Jane, CC BY 2.0.";

  afterEach(() => {
    vi.unstubAllGlobals();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("WordPress: uploads the file, sets alt text and caption, and makes it the featured image", async () => {
    const file = setup();
    const wordpress = stubWordPress();
    const publisher = new WordPressPublisher(
      { endpoint: WORDPRESS_ENDPOINT, username: "u", applicationPassword: "p" },
      logger,
      { list: async () => [], resolve: async () => ({ id: 1, name: "News" }) },
      { list: async () => [], resolveMany: async () => [{ id: 2, name: "ai" }] }
    );

    const result = await publisher.publish(
      article({ file, contentType: "image/jpeg", alt: "A coffee cup", caption })
    );

    expect(result.success).toBe(true);
    expect(wordpress.media).toEqual([
      expect.objectContaining({
        fileName: "coffee.jpg",
        type: "image/jpeg",
        size: JPEG.length,
        alt_text: "A coffee cup",
        caption: expect.stringContaining('<a href="https://www.flickr.com/photos/b/2">Coffee</a>')
      })
    ]);
    expect(wordpress.posts[0]!.featured_media).toBe(wordpress.media[0]!.id);
    expect(result.metadata).toMatchObject({ cover: { mediaId: wordpress.media[0]!.id } });

    // Publishing again (an update) keeps the featured image: nothing is uploaded twice.
    await publisher.publish(article({ file, contentType: "image/jpeg", alt: "A coffee cup" }));
    expect(wordpress.media).toHaveLength(1);
  });

  it("WordPress: an image that may not be copied is left out, and the article still goes out", async () => {
    setup();
    const wordpress = stubWordPress();
    const publisher = new WordPressPublisher(
      { endpoint: WORDPRESS_ENDPOINT, username: "u", applicationPassword: "p" },
      logger,
      { list: async () => [], resolve: async () => ({ id: 1, name: "News" }) },
      { list: async () => [], resolveMany: async () => [] }
    );
    const result = await publisher.publish(
      article({ url: "https://images.unsplash.com/photo-1", contentType: "image/jpeg", alt: "x" })
    );
    expect(result.success).toBe(true);
    expect(wordpress.media).toHaveLength(0);
    expect(result.metadata).toMatchObject({
      cover: { error: expect.stringContaining("may not be copied") }
    });
  });

  it("Ghost: uploads through the images API and sets the feature image, its alt text and caption", async () => {
    const file = setup();
    const ghost = stubGhost();
    const publisher = new GhostPublisher({ endpoint: GHOST_SITE, apiKey: GHOST_ADMIN_KEY }, logger);

    const result = await publisher.publish(
      article({ file, contentType: "image/jpeg", alt: "A coffee cup", caption })
    );

    expect(result.success).toBe(true);
    expect(ghost.uploads).toEqual([
      { name: "coffee.jpg", type: "image/jpeg", size: JPEG.length, purpose: "image" }
    ]);
    expect(ghost.posts[0]).toMatchObject({
      feature_image: `${GHOST_SITE}/content/images/coffee.jpg`,
      feature_image_alt: "A coffee cup",
      feature_image_caption: expect.stringContaining("Jane, CC BY 2.0.")
    });
  });

  it("Ghost: a hotlinked image is set by its address, without an upload", async () => {
    setup();
    const ghost = stubGhost();
    const publisher = new GhostPublisher({ endpoint: GHOST_SITE, apiKey: GHOST_ADMIN_KEY }, logger);
    await publisher.publish(
      article({
        url: "https://images.unsplash.com/photo-1?w=1080",
        contentType: "image/jpeg",
        alt: "x"
      })
    );
    expect(ghost.uploads).toHaveLength(0);
    expect(ghost.posts[0]!.feature_image).toBe("https://images.unsplash.com/photo-1?w=1080");
  });

  it("Markdown: the file next to the article and the image in the front matter", async () => {
    const file = setup();
    const out = path.join(dir, "out");
    const result = await new MarkdownPublisher({ outputDir: out }, logger).publish(
      article({ file, contentType: "image/jpeg", alt: "A coffee cup", caption })
    );
    expect(result.success).toBe(true);
    expect(fs.readFileSync(path.join(out, "coffee.jpg"))).toEqual(Buffer.from(JPEG));
    const markdown = fs.readFileSync(path.join(out, "coffee.md"), "utf8");
    expect(markdown).toContain("image: coffee.jpg");
    expect(markdown).toContain("image_alt: A coffee cup");
    expect(markdown).toContain("image_credit:");
  });
});

describe("downloading an image through the safe fetcher", () => {
  const transport = (contentType: string, body: Uint8Array) => async () => ({
    status: 200,
    headers: { "content-type": contentType },
    body: (async function* () {
      yield body;
    })(),
    destroy() {}
  });
  const resolver = async () => [{ address: "93.184.216.34", family: 4 as const }];

  it("returns the bytes of an allowed image type, and refuses other types and private hosts", async () => {
    const fetcher = new SafeContentFetcher({ resolver, transport: transport("image/jpeg", JPEG) });
    const fetched = await fetcher.fetch({
      url: "https://images.example/a.jpg",
      binary: { types: ["image/jpeg"], maxBytes: 100 }
    });
    expect(fetched.bytes).toEqual(JPEG);

    await expect(
      new SafeContentFetcher({ resolver, transport: transport("text/html", JPEG) }).fetch({
        url: "https://images.example/a.jpg",
        binary: { types: ["image/jpeg"] }
      })
    ).rejects.toMatchObject({ code: "fetch_unsupported_type" });
    await expect(
      fetcher.fetch({
        url: "https://images.example/a.jpg",
        binary: { types: ["image/jpeg"], maxBytes: 4 }
      })
    ).rejects.toMatchObject({ code: "fetch_too_large" });
    await expect(
      new SafeContentFetcher({
        resolver: async () => [{ address: "10.0.0.5", family: 4 as const }],
        transport: transport("image/jpeg", JPEG)
      }).fetch({ url: "https://intranet.example/a.jpg", binary: { types: ["image/jpeg"] } })
    ).rejects.toMatchObject({ code: "fetch_blocked" });
  });
});
