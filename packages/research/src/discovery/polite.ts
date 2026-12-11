import { FetchError, type ContentFetcher, type FetchedContent, type FetchRequest } from "../types";

import { parseRobots, robotsAllow } from "./robots";

export interface PoliteFetchOptions {
  /** How long the answer may be reused; 0 or absent: not cached. */
  cacheTtlMs?: number;
  /** Check the host's robots.txt first (sites found by discovery, not public APIs). */
  robots?: boolean;
}

/** The safe fetcher with good manners: spacing per host, a cache and robots.txt (ADR-061). */
export interface PoliteFetcher {
  fetch(request: FetchRequest, options?: PoliteFetchOptions): Promise<FetchedContent>;
  /** Whether robots.txt lets us read `url`; a missing or unreadable robots.txt allows. */
  allowed(url: string): Promise<boolean>;
}

export interface PoliteFetcherOptions {
  /** Minimum time between two requests to the same host. */
  minIntervalMs?: number;
  /** How long a host's robots.txt is reused. */
  robotsTtlMs?: number;
  userAgent?: string;
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Entries kept in the cache before the oldest is dropped. */
  maxEntries?: number;
}

export const DEFAULT_POLITE_INTERVAL_MS = 1_000;
const DEFAULT_ROBOTS_TTL_MS = 24 * 3_600_000;

export function createPoliteFetcher(
  fetcher: ContentFetcher,
  options: PoliteFetcherOptions = {}
): PoliteFetcher {
  const clock = options.clock ?? Date.now;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const interval = options.minIntervalMs ?? DEFAULT_POLITE_INTERVAL_MS;
  const maxEntries = options.maxEntries ?? 500;
  const agent = options.userAgent ?? "OpenBlogAgent";
  const cache = new Map<string, { at: number; content: FetchedContent }>();
  const robots = new Map<string, { at: number; rules: ReturnType<typeof parseRobots> }>();
  // When each host may be asked next; requests to one host wait in turn.
  const nextSlot = new Map<string, number>();

  async function paced(request: FetchRequest): Promise<FetchedContent> {
    const host = new URL(request.url).host;
    const now = clock();
    const slot = Math.max(now, nextSlot.get(host) ?? 0);
    nextSlot.set(host, slot + interval);
    if (slot > now) await sleep(slot - now);
    return fetcher.fetch(request);
  }

  async function rulesFor(url: URL) {
    const known = robots.get(url.origin);
    if (known && clock() - known.at < (options.robotsTtlMs ?? DEFAULT_ROBOTS_TTL_MS)) {
      return known.rules;
    }
    let rules: ReturnType<typeof parseRobots> = [];
    try {
      const page = await paced({ url: `${url.origin}/robots.txt` });
      if (page.status >= 200 && page.status < 300) rules = parseRobots(page.body, agent);
    } catch {
      // No robots.txt, or not readable: nothing is forbidden.
    }
    robots.set(url.origin, { at: clock(), rules });
    return rules;
  }

  async function allowed(url: string): Promise<boolean> {
    const parsed = new URL(url);
    return robotsAllow(await rulesFor(parsed), `${parsed.pathname}${parsed.search}`);
  }

  return {
    allowed,
    async fetch(request, fetchOptions = {}) {
      const ttl = fetchOptions.cacheTtlMs ?? 0;
      const hit = ttl > 0 ? cache.get(request.url) : undefined;
      if (hit && clock() - hit.at < ttl) return hit.content;
      if (fetchOptions.robots && !(await allowed(request.url))) {
        throw new FetchError({
          code: "fetch_blocked",
          message: "The site's robots.txt does not allow reading this page",
          url: request.url
        });
      }
      const content = await paced(request);
      if (ttl > 0) {
        cache.delete(request.url);
        cache.set(request.url, { at: clock(), content });
        if (cache.size > maxEntries) cache.delete(cache.keys().next().value!);
      }
      return content;
    }
  };
}
