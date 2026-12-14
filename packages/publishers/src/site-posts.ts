import { decodeHtmlEntities } from "./taxonomy/normalize";

/** Posts asked for per page when listing a target's live posts. */
export const SITE_POSTS_PAGE_SIZE = 100;

/** Plain text of a rendered HTML fragment (a title or an excerpt); null when nothing is left. */
export function plainText(html: string | null | undefined, maxLength = 400): string | null {
  if (!html) return null;
  const text = decodeHtmlEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  return text.length > maxLength ? `${text.slice(0, maxLength - 1).trimEnd()}…` : text;
}

/** File extension for an image media type. */
export function imageExtension(contentType: string): string {
  return { "image/png": "png", "image/webp": "webp" }[contentType] ?? "jpg";
}

/** A caption in Markdown as inline HTML (no surrounding paragraph), sanitized like the body. */
export function captionHtml(markdown: string, toHtml: (markdown: string) => string): string {
  return toHtml(markdown)
    .trim()
    .replace(/^<p>([\s\S]*)<\/p>$/, "$1");
}

/**
 * When a post to publish is scheduled for (ADR-067), else undefined: the caller (the calendar)
 * asks for a schedule only for a slot still ahead, so a target schedules such a post as given.
 */
export function futurePublishAt(article: {
  status?: string;
  publishAt?: string;
  schedule?: boolean;
}): Date | undefined {
  if (article.status !== "publish" || !article.schedule || !article.publishAt) return undefined;
  const at = new Date(article.publishAt);
  return Number.isNaN(at.getTime()) ? undefined : at;
}
