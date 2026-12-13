import { vi } from "vitest";

export const WORDPRESS_ENDPOINT = "https://blog.test/wp-json/wp/v2";

export interface FakePost {
  id: number;
  slug: string;
  status: string;
  link: string;
  title: string;
  excerpt?: string;
  date_gmt?: string;
  featured_media?: number;
}

/** A file uploaded to the media library (ADR-066). */
export interface FakeMedia {
  id: number;
  source_url: string;
  type: string;
  fileName: string;
  size: number;
  alt_text?: string;
  caption?: string;
}

export interface FakeWordPressOptions {
  /** Status codes returned by the first POST/PUT calls, then the server recovers. */
  failWrites?: number[];
}

/**
 * Stubs global `fetch` with a minimal WordPress REST server (posts, plus a fixed News category and ai tag) and returns its state.
 * Any URL outside the WordPress endpoint throws, so a test can never reach the network.
 */
export function stubWordPress(options: FakeWordPressOptions = {}) {
  const posts: FakePost[] = [];
  const media: FakeMedia[] = [];
  const requests: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
  const failures = [...(options.failWrites ?? [])];
  let nextId = 100;

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  const handler = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (!url.startsWith(WORDPRESS_ENDPOINT)) {
      throw new Error(`Unexpected network call to ${url}`);
    }
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const binary = init?.body instanceof Uint8Array;
    const body =
      init?.body && !binary
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : undefined;
    requests.push({ method, url, body });
    const parsed = new URL(url);

    if (method === "GET" && parsed.pathname.endsWith("/categories")) {
      return json([{ id: 1, name: "News", slug: "news" }]);
    }
    if (method === "GET" && parsed.pathname.endsWith("/tags")) {
      return json([{ id: 2, name: "ai", slug: "ai" }]);
    }
    if (method === "GET" && !parsed.searchParams.has("slug")) {
      // The published posts, page by page, as `listLivePosts` reads them.
      const status = parsed.searchParams.get("status") ?? "publish";
      const perPage = Number(parsed.searchParams.get("per_page") ?? 10);
      const page = Number(parsed.searchParams.get("page") ?? 1);
      const matching = posts.filter((post) => post.status === status);
      const pages = Math.max(1, Math.ceil(matching.length / perPage));
      return new Response(
        JSON.stringify(
          matching.slice((page - 1) * perPage, page * perPage).map((post) => ({
            id: post.id,
            link: post.link,
            slug: post.slug,
            date_gmt: post.date_gmt ?? "2026-01-01T00:00:00",
            title: { rendered: post.title },
            excerpt: { rendered: post.excerpt ? `<p>${post.excerpt}</p>` : "" }
          }))
        ),
        { status: 200, headers: { "X-WP-TotalPages": String(pages) } }
      );
    }
    if (method === "GET") {
      const slug = parsed.searchParams.get("slug");
      return json(posts.filter((post) => post.slug === slug));
    }

    const failure = failures.shift();
    if (failure) return json({ code: "boom" }, failure);

    if (method === "POST" && parsed.pathname.endsWith("/media") && binary) {
      const fileName = /filename="([^"]+)"/.exec(headers["Content-Disposition"] ?? "")?.[1] ?? "";
      const item: FakeMedia = {
        id: nextId++,
        source_url: `https://blog.test/wp-content/uploads/${fileName}`,
        type: headers["Content-Type"] ?? "",
        fileName,
        size: (init!.body as Uint8Array).length
      };
      media.push(item);
      return json(item, 201);
    }
    const mediaMatch = parsed.pathname.match(/\/media\/(\d+)$/);
    if (method === "POST" && mediaMatch) {
      const item = media.find((entry) => entry.id === Number(mediaMatch[1]));
      if (!item) return json({ code: "not_found" }, 404);
      Object.assign(item, body);
      return json(item);
    }

    if (method === "POST") {
      const post: FakePost = {
        id: nextId++,
        slug: String(body?.slug),
        status: String(body?.status),
        title: String(body?.title),
        link: `https://blog.test/${String(body?.slug)}`,
        ...(typeof body?.featured_media === "number" ? { featured_media: body.featured_media } : {})
      };
      posts.push(post);
      return json(post, 201);
    }

    const id = Number(parsed.pathname.split("/").pop());
    const post = posts.find((entry) => entry.id === id);
    if (!post) return json({ code: "not_found" }, 404);
    if (typeof body?.status === "string") post.status = body.status;
    return json(post);
  };

  vi.stubGlobal("fetch", vi.fn(handler));
  return {
    posts,
    media,
    requests,
    writes: () => requests.filter((request) => request.method !== "GET")
  };
}
