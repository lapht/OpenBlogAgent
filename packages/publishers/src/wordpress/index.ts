import { readFile } from "node:fs/promises";

import { z } from "zod";

import type { ILogger } from "@openblog/logger";
import type { ICategoryProvider, ITagProvider } from "../taxonomy/types";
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
import {
  WordPressRequestError,
  basicAuthHeader,
  isWordPressRestBase,
  normalizeWordPressEndpoint,
  wordpressFetch
} from "./http";
import { markdownToSafeHtml } from "./markdown";

export * from "./http";

const postResponseSchema = z.object({
  id: z.number().int(),
  link: z.string().url(),
  status: z.string(),
  slug: z.string(),
  featured_media: z.number().int().optional()
});

const mediaResponseSchema = z.object({ id: z.number().int(), source_url: z.string().optional() });

const livePostSchema = z.object({
  id: z.number().int(),
  link: z.string().url(),
  slug: z.string().optional(),
  date_gmt: z.string().nullable().optional(),
  title: z.object({ rendered: z.string() }).optional(),
  excerpt: z.object({ rendered: z.string() }).optional()
});

/** Only WordPress Application Passwords authenticate against the core REST API. */
export interface WordPressPublisherConfig {
  endpoint: string;
  username?: string;
  applicationPassword?: string;
  status?: "draft" | "publish";
  timeoutMs?: number;
  /**
   * What to do when a post with the same slug already exists: `update` it in place (default) or
   * fail with a `conflict` result.
   */
  onExisting?: "update" | "conflict";
}

export class WordPressPublisher implements IPublisher {
  readonly id = "wordpress";
  readonly schedules = true;
  readonly name = "WordPress Publisher";

  constructor(
    public readonly config: WordPressPublisherConfig,
    private readonly logger: ILogger,
    private readonly categoryProvider: ICategoryProvider,
    private readonly tagProvider: ITagProvider
  ) {}

  async validate(article: PublishArticle): Promise<PublisherValidationResult> {
    const issues: PublisherValidationIssue[] = [];
    if (!this.config.endpoint?.trim()) {
      issues.push({ field: "endpoint", message: "WordPress endpoint is required" });
    } else if (!isWordPressRestBase(normalizeWordPressEndpoint(this.config.endpoint))) {
      issues.push({
        field: "endpoint",
        message: "WordPress endpoint must be an http(s) URL ending in /wp-json/wp/v2"
      });
    }
    if (!this.config.username?.trim()) {
      issues.push({ field: "username", message: "WordPress username is required" });
    }
    if (!this.config.applicationPassword?.trim()) {
      issues.push({
        field: "applicationPassword",
        message: "WordPress application password is required"
      });
    }
    if (!article.title?.trim()) issues.push({ field: "title", message: "Title is required" });
    return { valid: issues.length === 0, issues };
  }

  supports(article: PublishArticle): boolean {
    return article.target === "wordpress";
  }

  async publish(article: PublishArticle): Promise<PublishResult> {
    const validation = await this.validate(article);
    if (!validation.valid) {
      this.logger.error("WordPress publisher validation failed", {
        slug: article.slug,
        issues: validation.issues
      });
      return {
        success: false,
        publisherId: this.id,
        publisherName: this.name,
        error: {
          code: "validation_failed",
          message: "WordPress publisher validation failed",
          details: { issues: validation.issues }
        }
      };
    }

    try {
      const categoryEntry = await this.categoryProvider.resolve(article.category);
      const tagEntries = await this.tagProvider.resolveMany(article.tags ?? []);

      const status = article.status ?? this.config.status ?? "draft";
      // A post due later is scheduled: WordPress puts a `future` post live at `date_gmt` (ADR-067).
      const scheduledFor = futurePublishAt(article);
      const payload = {
        title: article.title,
        slug: article.slug,
        content: markdownToSafeHtml(article.content),
        excerpt: article.summary,
        status: scheduledFor ? "future" : status,
        ...(scheduledFor ? { date_gmt: scheduledFor.toISOString().slice(0, 19) } : {}),
        categories: [categoryEntry.id],
        tags: tagEntries.map((t) => t.id)
      };

      this.logger.info("WordPress publisher payload prepared", {
        slug: article.slug,
        status: payload.status
      });

      const postEndpoint = `${normalizeWordPressEndpoint(this.config.endpoint)}/posts`;
      const headers = {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(
          this.config.username ?? "",
          this.config.applicationPassword ?? ""
        )
      };

      // Look the slug up before every write, so a retry after a timeout finds the earlier post.
      const existing = await this.findBySlug(postEndpoint, article.slug, headers);

      if (existing && (this.config.onExisting ?? "update") === "conflict") {
        this.logger.warn("WordPress post with this slug already exists", {
          slug: article.slug,
          id: existing.id
        });
        return {
          success: false,
          publisherId: this.id,
          publisherName: this.name,
          error: {
            code: "conflict",
            message: `A WordPress post with slug "${article.slug}" already exists (id ${existing.id})`,
            details: { slug: article.slug, id: existing.id, link: existing.link }
          }
        };
      }

      // The cover becomes the featured image; a post that already has one keeps it (a retry or
      // an update must not upload it again). A failed upload never stops the article.
      let cover: Record<string, unknown> | undefined;
      if (article.cover && !(existing?.featured_media && existing.featured_media > 0)) {
        try {
          const media = await this.uploadCover(article, headers.Authorization);
          (payload as Record<string, unknown>).featured_media = media.id;
          cover = { mediaId: media.id, url: media.source_url };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.warn("WordPress cover image not set", { slug: article.slug, error: message });
          cover = { error: message };
        }
      }

      // An update never changes the status of a post that is already live unless asked to publish.
      const updatePayload: Partial<typeof payload> = { ...payload };
      if (status !== "publish") {
        delete updatePayload.status;
      }

      const response = await wordpressFetch(
        existing ? `${postEndpoint}/${existing.id}` : postEndpoint,
        {
          method: existing ? "PUT" : "POST",
          headers,
          body: JSON.stringify(existing ? updatePayload : payload)
        },
        this.config.timeoutMs
      );

      const parsed = postResponseSchema.safeParse(await response.json().catch(() => undefined));
      if (!parsed.success) {
        throw new WordPressRequestError(
          "unexpected_response",
          "WordPress returned a response without a valid post id, link, status and slug",
          response.status
        );
      }

      return {
        success: true,
        publisherId: this.id,
        publisherName: this.name,
        metadata: {
          id: parsed.data.id,
          link: parsed.data.link,
          status: parsed.data.status,
          slug: parsed.data.slug,
          endpoint: postEndpoint,
          action: existing ? "updated" : "created",
          ...(cover ? { cover } : {})
        }
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown WordPress publish error";
      const code = error instanceof WordPressRequestError ? error.code : "publish_failed";
      this.logger.error("WordPress publisher error", { slug: article.slug, code, error: message });
      return {
        success: false,
        publisherId: this.id,
        publisherName: this.name,
        error: {
          code,
          message,
          details: {
            slug: article.slug,
            ...(error instanceof WordPressRequestError && error.status
              ? { status: error.status }
              : {})
          }
        }
      };
    }
  }

  /**
   * Uploads the cover to the media library with its alt text and credit as caption (ADR-066).
   * An image that may only be shown from its source (Unsplash) cannot be a WordPress featured
   * image, so it is refused here.
   */
  private async uploadCover(
    article: PublishArticle,
    authorization: string
  ): Promise<z.infer<typeof mediaResponseSchema>> {
    const cover = article.cover!;
    if (!cover.file) {
      throw new WordPressRequestError(
        "invalid_request",
        "WordPress featured images must be uploaded; this image may not be copied"
      );
    }
    const base = normalizeWordPressEndpoint(this.config.endpoint);
    const fileName = `${article.slug}.${imageExtension(cover.contentType)}`;
    const uploaded = await wordpressFetch(
      `${base}/media`,
      {
        method: "POST",
        headers: {
          Authorization: authorization,
          "Content-Type": cover.contentType,
          "Content-Disposition": `attachment; filename="${fileName}"`
        },
        body: await readFile(cover.file)
      },
      this.config.timeoutMs
    );
    const media = mediaResponseSchema.safeParse(await uploaded.json().catch(() => undefined));
    if (!media.success) {
      throw new WordPressRequestError(
        "unexpected_response",
        "WordPress returned an invalid response to the image upload",
        uploaded.status
      );
    }
    await wordpressFetch(
      `${base}/media/${media.data.id}`,
      {
        method: "POST",
        headers: { Authorization: authorization, "Content-Type": "application/json" },
        body: JSON.stringify({
          alt_text: cover.alt,
          ...(cover.caption ? { caption: captionHtml(cover.caption, markdownToSafeHtml) } : {})
        })
      },
      this.config.timeoutMs
    );
    return media.data;
  }

  /**
   * Authenticates with `GET /users/me` and lists one post (read-only): wrong credentials, a site
   * without the REST API or a user who cannot read drafts fail here, not at publish time.
   */
  async checkConnection(): Promise<{ detail: string }> {
    const base = normalizeWordPressEndpoint(this.config.endpoint);
    if (!isWordPressRestBase(base)) {
      throw new WordPressRequestError(
        "invalid_request",
        "OPENBLOG_WORDPRESS_ENDPOINT must be the REST API base, ending in /wp-json/wp/v2"
      );
    }
    if (!this.config.username || !this.config.applicationPassword) {
      throw new WordPressRequestError(
        "auth_failed",
        "OPENBLOG_WORDPRESS_USERNAME and OPENBLOG_WORDPRESS_APPLICATION_PASSWORD are required"
      );
    }
    const headers = {
      Accept: "application/json",
      Authorization: basicAuthHeader(this.config.username, this.config.applicationPassword)
    };
    const me = await wordpressFetch(
      `${base}/users/me?context=edit`,
      { method: "GET", headers },
      this.config.timeoutMs
    );
    const user = z
      .object({ name: z.string().optional(), slug: z.string().optional() })
      .safeParse(await me.json().catch(() => undefined));
    await wordpressFetch(
      `${base}/posts?per_page=1&status=draft&_fields=id`,
      { method: "GET", headers },
      this.config.timeoutMs
    );
    const name = user.success ? (user.data.name ?? user.data.slug) : undefined;
    return { detail: `Authenticated${name ? ` as ${name}` : ""}; drafts can be read` };
  }

  /** Sets the post with this slug back to draft; throws when it is missing or the update fails. */
  async unpublish(slug: string): Promise<{ detail: string }> {
    const postEndpoint = `${normalizeWordPressEndpoint(this.config.endpoint)}/posts`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: basicAuthHeader(
        this.config.username ?? "",
        this.config.applicationPassword ?? ""
      )
    };
    const existing = await this.findBySlug(postEndpoint, slug, headers);
    if (!existing) {
      throw new WordPressRequestError("not_found", `No WordPress post with slug "${slug}"`);
    }
    await wordpressFetch(
      `${postEndpoint}/${existing.id}`,
      { method: "PUT", headers, body: JSON.stringify({ status: "draft" }) },
      this.config.timeoutMs
    );
    return { detail: `Post ${existing.id} set back to draft` };
  }

  /**
   * The published posts, newest first, page by page (ADR-065). Read-only; the `X-WP-TotalPages`
   * header ends the paging, and `MAX_SITE_POSTS` caps it.
   */
  async listLivePosts(): Promise<SitePost[]> {
    const postEndpoint = `${normalizeWordPressEndpoint(this.config.endpoint)}/posts`;
    const headers: Record<string, string> = { Accept: "application/json" };
    if (this.config.username && this.config.applicationPassword) {
      headers.Authorization = basicAuthHeader(
        this.config.username,
        this.config.applicationPassword
      );
    }
    const posts: SitePost[] = [];
    for (let page = 1; posts.length < MAX_SITE_POSTS; page += 1) {
      const query = new URLSearchParams({
        status: "publish",
        per_page: String(SITE_POSTS_PAGE_SIZE),
        page: String(page),
        orderby: "date",
        order: "desc",
        _fields: "id,link,slug,date_gmt,title,excerpt"
      });
      const response = await wordpressFetch(
        `${postEndpoint}?${query.toString()}`,
        { method: "GET", headers },
        this.config.timeoutMs
      );
      const parsed = z
        .array(livePostSchema)
        .safeParse(await response.json().catch(() => undefined));
      if (!parsed.success) {
        throw new WordPressRequestError(
          "unexpected_response",
          "WordPress returned an invalid response when listing the published posts",
          response.status
        );
      }
      for (const post of parsed.data) {
        const title = plainText(post.title?.rendered, 300);
        if (!title) continue;
        posts.push({
          id: String(post.id),
          url: post.link,
          title,
          slug: post.slug || null,
          excerpt: plainText(post.excerpt?.rendered),
          publishedAt: post.date_gmt ? `${post.date_gmt}Z` : null
        });
      }
      const totalPages = Number(response.headers?.get?.("x-wp-totalpages") ?? "");
      if (parsed.data.length < SITE_POSTS_PAGE_SIZE || (totalPages > 0 && page >= totalPages))
        break;
    }
    return posts.slice(0, MAX_SITE_POSTS);
  }

  /** Read-only lookup used by the duplicate policy; failures are thrown to the caller. */
  async findExisting(article: Pick<PublishArticle, "slug">): Promise<ExistingPost | null> {
    const found = await this.findBySlug(
      `${normalizeWordPressEndpoint(this.config.endpoint)}/posts`,
      article.slug,
      {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(
          this.config.username ?? "",
          this.config.applicationPassword ?? ""
        )
      }
    );
    return found ? { id: String(found.id), url: found.link } : null;
  }

  /** The post with exactly this slug in any status, or undefined. Lookup failures abort the publish. */
  private async findBySlug(
    postEndpoint: string,
    slug: string,
    headers: Record<string, string>
  ): Promise<z.infer<typeof postResponseSchema> | undefined> {
    const query = new URLSearchParams({ slug, status: "any" });
    const response = await wordpressFetch(
      `${postEndpoint}?${query.toString()}`,
      { method: "GET", headers },
      this.config.timeoutMs
    );
    const parsed = z
      .array(postResponseSchema)
      .safeParse(await response.json().catch(() => undefined));

    if (!parsed.success) {
      throw new WordPressRequestError(
        "unexpected_response",
        "WordPress returned an invalid response when looking up the post by slug",
        response.status
      );
    }

    return parsed.data.find((post) => post.slug === slug);
  }
}
