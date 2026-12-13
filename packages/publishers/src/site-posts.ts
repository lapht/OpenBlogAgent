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
