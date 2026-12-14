import { readFile } from "node:fs/promises";

import { z } from "zod";

import type { ILogger } from "@openblog/logger";

import type {
  ExistingPost,
  IPublisher,
  PublishArticle,
  PublishResult,
  PublisherValidationIssue,
  PublisherValidationResult,
  SitePost
} from "../types";
import { MAX_SITE_POSTS } from "../types";
import {
  captionHtml,
  futurePublishAt,
  imageExtension,
  plainText,
  SITE_POSTS_PAGE_SIZE
} from "../site-posts";
import { markdownToSafeHtml } from "../wordpress/markdown";
import {
  GHOST_ACCEPT_VERSION,
  GhostRequestError,
  createGhostToken,
  ghostAdminBase,
  ghostFetch,
  isGhostEndpoint,
  parseGhostAdminKey
} from "./http";

export * from "./http";

const postSchema = z.object({
  id: z.string().min(1),
  url: z.string().url(),
  status: z.string(),
  slug: z.string(),
  updated_at: z.string().optional(),
  feature_image: z.string().nullable().optional()
});

const imageUploadSchema = z.object({ images: z.array(z.object({ url: z.string().url() })).min(1) });

/** Ghost limits the alt text of the feature image to 191 characters. */
const MAX_FEATURE_ALT_LENGTH = 191;

const postsResponseSchema = z.object({ posts: z.array(postSchema).min(1) });

const livePostsSchema = z.object({
  posts: z.array(
    z.object({
      id: z.string().min(1),
      url: z.string().url(),
      title: z.string().nullable().optional(),
      slug: z.string().optional(),
      custom_excerpt: z.string().nullable().optional(),
      published_at: z.string().nullable().optional()
    })
  ),
  meta: z
    .object({ pagination: z.object({ pages: z.number().optional() }).partial() })
    .partial()
    .optional()
});

/** Ghost caps the custom excerpt at 300 characters. */
const MAX_EXCERPT_LENGTH = 300;

export interface GhostPublisherConfig {
  /** The site URL, e.g. `https://blog.example.com` (the Admin API path is added). */
  endpoint: string;
  /** Admin API key, `<id>:<secret>`, from a custom integration in Ghost. */
  apiKey?: string;
  status?: "draft" | "publish";
  timeoutMs?: number;
}

export class GhostPublisher implements IPublisher {
  readonly id = "ghost";
  readonly schedules = true;
  readonly name = "Ghost Publisher";

  constructor(
    public readonly config: GhostPublisherConfig,
    private readonly logger: ILogger
  ) {}

  async validate(article: PublishArticle): Promise<PublisherValidationResult> {
    const issues: PublisherValidationIssue[] = [];

    if (!this.config.endpoint?.trim()) {
      issues.push({ field: "endpoint", message: "Ghost endpoint is required" });
    } else if (!isGhostEndpoint(this.config.endpoint.trim())) {
      issues.push({ field: "endpoint", message: "Ghost endpoint must be an http(s) URL" });
    }

    if (!this.config.apiKey?.trim()) {
      issues.push({ field: "apiKey", message: "Ghost Admin API key is required" });
    } else if (!parseGhostAdminKey(this.config.apiKey)) {
      issues.push({ field: "apiKey", message: "Ghost Admin API key must look like <id>:<secret>" });
    }

    if (!article.title?.trim()) {
      issues.push({ field: "title", message: "Title is required" });
    }

    return { valid: issues.length === 0, issues };
  }

  supports(article: PublishArticle): boolean {
    return article.target === "ghost";
  }

  async publish(article: PublishArticle): Promise<PublishResult> {
    const validation = await this.validate(article);
    if (!validation.valid) {
      this.logger.error("Ghost publisher validation failed", {
        slug: article.slug,
        issues: validation.issues
      });
      return this.failure(article, "validation_failed", "Ghost publisher validation failed", {
        issues: validation.issues
      });
    }

    try {
      const base = ghostAdminBase(this.config.endpoint);
      const status = article.status ?? this.config.status ?? "draft";
      const scheduledFor = futurePublishAt(article);

      // Ghost has no categories: the category becomes the first (primary) tag.
      const tagNames = [...new Set([article.category, ...(article.tags ?? [])].filter(Boolean))];
      const post = {
        title: article.title,
        slug: article.slug,
        html: markdownToSafeHtml(article.content),
        custom_excerpt: article.summary.slice(0, MAX_EXCERPT_LENGTH),
        tags: tagNames.map((name) => ({ name })),
        status: status === "publish" ? (scheduledFor ? "scheduled" : "published") : "draft",
        // A post due later is scheduled: Ghost puts a `scheduled` post live at `published_at`.
        ...(scheduledFor ? { published_at: scheduledFor.toISOString() } : {})
      };

      this.logger.info("Ghost publisher payload prepared", { slug: article.slug, status });

      // Look the slug up before every write, so a retry after a timeout finds the earlier post.
      const existing = await this.findBySlug(base, article.slug);

      // The cover becomes the feature image; a post that already has one keeps it (a retry or an
      // update must not upload it again). A failed upload never stops the article.
      let cover: Record<string, unknown> | undefined;
      if (article.cover && !existing?.feature_image) {
        try {
          const url = await this.coverUrl(base, article);
          Object.assign(post, {
            feature_image: url,
            feature_image_alt: article.cover.alt.slice(0, MAX_FEATURE_ALT_LENGTH),
            ...(article.cover.caption
              ? { feature_image_caption: captionHtml(article.cover.caption, markdownToSafeHtml) }
              : {})
          });
          cover = { url, uploaded: Boolean(article.cover.file) };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.warn("Ghost cover image not set", { slug: article.slug, error: message });
          cover = { error: message };
        }
      }

      // An update never takes a live post offline unless asked to publish.
      const update: Partial<typeof post> = { ...post };
      if (status !== "publish") {
        delete update.status;
      }
      const body = existing ? { ...update, updated_at: existing.updated_at } : post;

      const response = await ghostFetch(
        existing ? `${base}/posts/${existing.id}/?source=html` : `${base}/posts/?source=html`,
        {
          method: existing ? "PUT" : "POST",
          headers: this.headers(),
          body: JSON.stringify({ posts: [body] })
        },
        { timeoutMs: this.config.timeoutMs }
      );

      const parsed = postsResponseSchema.safeParse(await response.json().catch(() => undefined));
      if (!parsed.success) {
        throw new GhostRequestError(
          "unexpected_response",
          "Ghost returned a response without a valid post id, url, status and slug",
          response.status
        );
      }
      const saved = parsed.data.posts[0]!;

      return {
        success: true,
        publisherId: this.id,
        publisherName: this.name,
        metadata: {
          id: saved.id,
          link: saved.url,
          status: saved.status,
          slug: saved.slug,
          ...(cover ? { cover } : {}),
          endpoint: base,
          action: existing ? "updated" : "created"
        }
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown Ghost publish error";
      const code = error instanceof GhostRequestError ? error.code : "publish_failed";
      this.logger.error("Ghost publisher error", { slug: article.slug, code, error: message });
      return this.failure(article, code, message, {
        slug: article.slug,
        ...(error instanceof GhostRequestError && error.status ? { status: error.status } : {})
      });
    }
  }

  /** Lists one post through the Admin API (read-only): a wrong key or site fails here. */
  async checkConnection(): Promise<{ detail: string }> {
    if (!this.config.apiKey) {
      throw new GhostRequestError("auth_failed", "OPENBLOG_GHOST_ADMIN_API_KEY is required");
    }
    await ghostFetch(
      `${ghostAdminBase(this.config.endpoint)}/posts/?limit=1&fields=id`,
      { method: "GET", headers: this.headers() },
      { timeoutMs: this.config.timeoutMs }
    );
    return { detail: "Admin API key accepted; posts can be read" };
  }

  /** Sets the post with this slug back to draft; throws when it is missing or the update fails. */
  async unpublish(slug: string): Promise<{ detail: string }> {
    const base = ghostAdminBase(this.config.endpoint);
    const existing = await this.findBySlug(base, slug);
    if (!existing) {
      throw new GhostRequestError("not_found", `No Ghost post with slug "${slug}"`);
    }
    await ghostFetch(
      `${base}/posts/${existing.id}/`,
      {
        method: "PUT",
        headers: this.headers(),
        body: JSON.stringify({ posts: [{ status: "draft", updated_at: existing.updated_at }] })
      },
      { timeoutMs: this.config.timeoutMs }
    );
    return { detail: `Post ${existing.id} set back to draft` };
  }

  /** The published posts, newest first, page by page (ADR-065). Read-only. */
  async listLivePosts(): Promise<SitePost[]> {
    const base = ghostAdminBase(this.config.endpoint);
    const posts: SitePost[] = [];
    for (let page = 1; posts.length < MAX_SITE_POSTS; page += 1) {
      const query = new URLSearchParams({
        filter: "status:published",
        limit: String(SITE_POSTS_PAGE_SIZE),
        page: String(page),
        order: "published_at desc",
        fields: "id,url,title,slug,custom_excerpt,published_at"
      });
      const response = await ghostFetch(
        `${base}/posts/?${query.toString()}`,
        { method: "GET", headers: this.headers() },
        { timeoutMs: this.config.timeoutMs }
      );
      const parsed = livePostsSchema.safeParse(await response.json().catch(() => undefined));
      if (!parsed.success) {
        throw new GhostRequestError(
          "unexpected_response",
          "Ghost returned an invalid response when listing the published posts",
          response.status
        );
      }
      for (const post of parsed.data.posts) {
        const title = plainText(post.title, 300);
        if (!title) continue;
        posts.push({
          id: post.id,
          url: post.url,
          title,
          slug: post.slug || null,
          excerpt: plainText(post.custom_excerpt),
          publishedAt: post.published_at ?? null
        });
      }
      const pages = parsed.data.meta?.pagination?.pages;
      if (parsed.data.posts.length < SITE_POSTS_PAGE_SIZE || (pages !== undefined && page >= pages))
        break;
    }
    return posts.slice(0, MAX_SITE_POSTS);
  }

  /** Read-only lookup used by the duplicate policy; failures are thrown to the caller. */
  async findExisting(article: Pick<PublishArticle, "slug">): Promise<ExistingPost | null> {
    const found = await this.findBySlug(ghostAdminBase(this.config.endpoint), article.slug);
    return found ? { id: found.id, url: found.url } : null;
  }

  /**
   * Where the feature image is: uploaded through the images API, or, for an image that may only
   * be shown from its source (Unsplash), that address as is (ADR-066).
   */
  private async coverUrl(base: string, article: PublishArticle): Promise<string> {
    const cover = article.cover!;
    if (!cover.file) {
      if (!cover.url)
        throw new GhostRequestError("invalid_request", "The cover has no file and no address");
      return cover.url;
    }
    const fileName = `${article.slug}.${imageExtension(cover.contentType)}`;
    const form = new FormData();
    form.append(
      "file",
      new Blob([await readFile(cover.file)], { type: cover.contentType }),
      fileName
    );
    form.append("purpose", "image");
    form.append("ref", fileName);
    const { "Content-Type": _json, ...headers } = this.headers();
    void _json;
    const response = await ghostFetch(
      `${base}/images/upload/`,
      { method: "POST", headers, body: form },
      { timeoutMs: this.config.timeoutMs }
    );
    const parsed = imageUploadSchema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) {
      throw new GhostRequestError(
        "unexpected_response",
        "Ghost returned an invalid response to the image upload",
        response.status
      );
    }
    return parsed.data.images[0]!.url;
  }

  /** A fresh token per request: they last five minutes, and a run can take longer than that. */
  private headers(): Record<string, string> {
    return {
      "Content-Type": "application/json",
      "Accept-Version": GHOST_ACCEPT_VERSION,
      Authorization: `Ghost ${createGhostToken(this.config.apiKey ?? "")}`
    };
  }

  /** The post with exactly this slug in any status, or undefined (Ghost answers 404). */
  private async findBySlug(
    base: string,
    slug: string
  ): Promise<z.infer<typeof postSchema> | undefined> {
    const response = await ghostFetch(
      `${base}/posts/slug/${encodeURIComponent(slug)}/`,
      { method: "GET", headers: this.headers() },
      { timeoutMs: this.config.timeoutMs, allow: [404] }
    );
    if (response.status === 404) {
      return undefined;
    }

    const parsed = postsResponseSchema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) {
      throw new GhostRequestError(
        "unexpected_response",
        "Ghost returned an invalid response when looking up the post by slug",
        response.status
      );
    }
    return parsed.data.posts.find((post) => post.slug === slug);
  }

  private failure(
    article: PublishArticle,
    code: string,
    message: string,
    details: Record<string, unknown>
  ): PublishResult {
    return {
      success: false,
      publisherId: this.id,
      publisherName: this.name,
      error: { code, message, details: { slug: article.slug, ...details } }
    };
  }
}
