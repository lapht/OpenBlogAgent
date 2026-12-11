import { toPlainText } from "../topics/text";

/** A Wikipedia page found by a search. */
export interface WikipediaPage {
  title: string;
  /** Canonical address of the page. */
  url: string;
  /** Wikidata's short description, else the search excerpt as plain text. */
  summary?: string;
}

/** The Wikipedia of a language code: `pt-BR` reads `pt.wikipedia.org`. */
export function wikipediaHost(language: string): string {
  const code = language.toLowerCase().split(/[-_]/)[0]!;
  return `${/^[a-z]{2,3}$/.test(code) ? code : "en"}.wikipedia.org`;
}

export function wikipediaPageUrl(language: string, key: string): string {
  return `https://${wikipediaHost(language)}/wiki/${encodeURIComponent(key.replace(/ /g, "_"))}`;
}

/** The REST search address (no key needed). */
export function wikipediaSearchUrl(language: string, query: string, limit: number): string {
  const params = new URLSearchParams({ q: query, limit: String(limit) });
  return `https://${wikipediaHost(language)}/w/rest.php/v1/search/page?${params}`;
}

/** The Action API address of a page's external links. */
export function wikipediaLinksUrl(language: string, title: string): string {
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    prop: "extlinks",
    ellimit: "100",
    titles: title
  });
  return `https://${wikipediaHost(language)}/w/api.php?${params}`;
}

/** Pages of a REST search answer; disambiguation and list pages are left out. Throws on another shape. */
export function parseWikipediaSearch(body: string, language: string): WikipediaPage[] {
  const data = JSON.parse(body) as {
    pages?: Array<{ key?: string; title?: string; description?: string | null; excerpt?: string }>;
  };
  if (!Array.isArray(data.pages)) throw new Error("Not a Wikipedia search answer");
  return data.pages.flatMap((page) => {
    if (!page.key || !page.title) return [];
    const description = page.description?.trim();
    if (description && /disambiguation|disambigua|homonymie|desambiguación/i.test(description)) {
      return [];
    }
    const summary = description || (page.excerpt ? toPlainText(page.excerpt, 300) : "");
    return [
      {
        title: page.title,
        url: wikipediaPageUrl(language, page.key),
        ...(summary ? { summary } : {})
      }
    ];
  });
}

/** Hosts that link to everything and say nothing about a subject. */
const GENERIC_HOSTS =
  /(^|\.)(wikipedia\.org|wikimedia\.org|wikidata\.org|archive\.org|doi\.org|google\.[a-z.]+|books\.google\.[a-z.]+|youtube\.com|facebook\.com|twitter\.com|x\.com|instagram\.com|linkedin\.com|worldcat\.org|jstor\.org|amazon\.[a-z.]+|treccani\.it|britannica\.com|isbn\.[a-z]+|openlibrary\.org|viaf\.org|nih\.gov|github\.com|imdb\.com|loc\.gov|ndl\.go\.jp|bnf\.fr|d-nb\.info|bne\.es|nli\.org\.il|sbn\.it|idref\.fr|europeana\.eu|catalogo\.beniculturali\.it|bbc\.co\.uk|nytimes\.com)$/i;

/**
 * The sites a page links to (one origin each, generic hosts left out), most linked first: the
 * seeds of feed discovery.
 */
export function parseWikipediaLinks(body: string): string[] {
  const data = JSON.parse(body) as {
    query?: { pages?: Array<{ extlinks?: Array<{ url?: string }> }> };
  };
  const counts = new Map<string, number>();
  for (const page of data.query?.pages ?? []) {
    for (const link of page.extlinks ?? []) {
      try {
        const url = new URL(link.url?.startsWith("//") ? `https:${link.url}` : (link.url ?? ""));
        if (!/^https?:$/.test(url.protocol) || GENERIC_HOSTS.test(url.hostname)) continue;
        counts.set(url.origin, (counts.get(url.origin) ?? 0) + 1);
      } catch {
        // not a URL
      }
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([origin]) => origin);
}
