import type { Identifier } from "@openblog/types";

/** The cover image of an article, set as the post's featured image (ADR-066). */
export interface PublishCover {
  /** Local file to upload; absent for an image shown from its source's address. */
  file?: string;
  /** Address of an image that must not be copied (Unsplash): shown as is where the target allows. */
  url?: string;
  /** `image/jpeg`, `image/png` or `image/webp`. */
  contentType: string;
  alt: string;
  /** Credit line in Markdown (author, license, site), shown as the caption. */
  caption?: string;
}

export interface PublishArticle {
  title: string;
  slug: string;
  summary: string;
  content: string;
  createdAt: string;
  updatedAt: string;
  tags: string[];
  category: string;
  author: string;
  language: string;
  /**
   * Whether the post goes live. Wins over the publisher's own configured status; absent means the
   * publisher's default (a draft for WordPress).
   */
  status?: "draft" | "publish";
  /**
   * With `status: "publish"`: the calendar's slot (ISO 8601) the post belongs to (ADR-067), its
   * publication date where the target takes one (the Markdown front matter's `date`).
   */
  publishAt?: string;
  /**
   * With `publishAt` still ahead: a target that schedules natively (`IPublisher.schedules`) keeps
   * the post scheduled and puts it live then. Absent or false: live now.
   */
  schedule?: boolean;
  /**
   * The article is a revision of the draft this workflow already sent under this slug, so a target
   * that protects existing files may replace that draft.
   */
  revisesDraft?: boolean;
  target?: string;
  publisherId?: string;
  /** The cover image; a target that cannot set it publishes the article without it. */
  cover?: PublishCover;
  metadata?: Record<string, unknown>;
}

export interface PublisherValidationIssue {
  field: string;
  message: string;
}

export interface PublisherValidationResult {
  valid: boolean;
  issues: PublisherValidationIssue[];
}

export interface PublisherErrorData {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface PublishResult {
  success: boolean;
  publisherId: string;
  publisherName: string;
  outputPath?: string;
  metadata?: Record<string, unknown>;
  error?: PublisherErrorData;
}

/** A post that already exists on the target, found by slug. */
export interface ExistingPost {
  id?: string;
  url?: string;
}

/** A post that is live on the target, as internal linking needs it (ADR-065). */
export interface SitePost {
  /** The target's own id of the post. */
  id: string;
  url: string;
  title: string;
  slug: string | null;
  /** Plain-text excerpt; null when the post has none. */
  excerpt: string | null;
  publishedAt: string | null;
}

/** Posts read from a target at most, newest first. */
export const MAX_SITE_POSTS = 1000;

export interface IPublisher {
  id: Identifier;
  name: string;
  /**
   * The target keeps a post scheduled for `publishAt` and puts it live by itself (WordPress
   * `future`, Ghost `scheduled`). Absent: the post must be sent when it is due (ADR-067).
   */
  readonly schedules?: boolean;
  validate(article: PublishArticle): Promise<PublisherValidationResult>;
  supports(article: PublishArticle): boolean;
  publish(article: PublishArticle): Promise<PublishResult>;
  /** Looks the article's slug up on the target without writing. Optional. */
  findExisting?(article: Pick<PublishArticle, "slug">): Promise<ExistingPost | null>;
  /**
   * Checks that the target is reachable with the configured credentials, creating and changing
   * nothing on it. Resolves with what was checked; throws with the reason otherwise. Optional.
   */
  checkConnection?(): Promise<{ detail: string }>;
  /**
   * Sets the live post with this slug back to draft (the autopilot's post-publish check, ADR-059).
   * Resolves with what was done; throws with the reason. Optional: targets without drafts lack it.
   */
  unpublish?(slug: string): Promise<{ detail: string }>;
  /**
   * The posts that are live on the target, newest first, at most `MAX_SITE_POSTS` (ADR-065).
   * Read-only; throws with the reason. Optional: targets without addresses lack it.
   */
  listLivePosts?(): Promise<SitePost[]>;
}

export interface PublisherManagerConfig {
  defaultPublisherId?: string;
}

export interface IPublisherManager {
  register(publisher: IPublisher): void;
  publish(article: PublishArticle, options?: { publisherId?: string }): Promise<PublishResult>;
  /** Asks the selected publisher whether the slug is already published; null if it cannot tell. */
  findExisting?(
    article: Pick<PublishArticle, "slug">,
    options?: { publisherId?: string }
  ): Promise<ExistingPost | null>;
  /** Whether the selected publisher schedules future posts by itself (ADR-067). */
  canSchedule?(options?: { publisherId?: string }): boolean;
  /** Sets a live post back to draft on the selected publisher; throws when it cannot. */
  unpublish?(slug: string, options?: { publisherId?: string }): Promise<{ detail: string }>;
  /** The live posts of the selected publisher; null when it cannot list them. */
  listLivePosts?(options?: { publisherId?: string }): Promise<SitePost[] | null>;
}
