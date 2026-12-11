const FEED_TYPES = /^application\/(rss|atom)\+xml$/i;

function attributes(tag: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of tag.matchAll(/([a-z-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    result[match[1]!.toLowerCase()] = match[3] ?? match[4] ?? match[5] ?? "";
  }
  return result;
}

/**
 * The feeds a page announces with `<link rel="alternate" type="application/rss+xml|atom+xml">`,
 * as absolute URLs, in page order; comment feeds are left out.
 */
export function discoverFeedLinks(
  html: string,
  baseUrl: string
): Array<{ url: string; title?: string }> {
  const head = html.slice(0, 200_000);
  const seen = new Set<string>();
  const feeds: Array<{ url: string; title?: string }> = [];
  for (const match of head.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = attributes(match[0]);
    const rel = (attrs.rel ?? "").toLowerCase().split(/\s+/);
    if (!rel.includes("alternate") || !FEED_TYPES.test(attrs.type ?? "") || !attrs.href) continue;
    if (/comment/i.test(attrs.title ?? "") || /comments?\/feed/i.test(attrs.href)) continue;
    try {
      const url = new URL(attrs.href.replace(/&amp;/g, "&"), baseUrl).toString();
      if (!/^https?:/.test(url) || seen.has(url)) continue;
      seen.add(url);
      feeds.push({ url, ...(attrs.title ? { title: attrs.title } : {}) });
    } catch {
      // not a URL
    }
  }
  return feeds;
}
