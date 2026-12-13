import type { ILogger } from "@openblog/logger";
import {
  discoverFeedLinks,
  FetchError,
  parseFeed,
  parseWikipediaLinks,
  parseWikipediaSearch,
  titleTokens,
  wikipediaHost,
  wikipediaLinksUrl,
  wikipediaSearchUrl,
  type PoliteFetcher,
  type SourceReport,
  type TopicCandidate,
  type WikipediaPage
} from "@openblog/research";
import type { ManagedSourceRecord, ManagedSourceStore, ServerStateStore } from "@openblog/storage";
import { foldText, mentionsExcluded, type EditorialProfile } from "@openblog/types";

import type { SemanticIndex } from "./semantic";

/** Wikipedia searches per collection; the subtopics are taken in turn (ADR-061). */
export const WIKIPEDIA_QUERIES_PER_COLLECTION = 6;
const WIKIPEDIA_RESULTS = 3;
/** Feeds read at most; discovery stops looking once this many are active. */
export const MAX_ACTIVE_FEEDS = 20;
/** New sites looked at per collection. */
export const SITES_PER_COLLECTION = 3;
/** Consecutive failed reads, or off-topic collections, after which a feed is dropped. */
export const DROP_AFTER = 3;
/** Share of a feed's entries that must be on topic for the feed to count as on topic. */
export const ON_TOPIC_MIN_SHARE = 0.2;
/** Similarity (embeddings) from which an entry is on topic for a subject. */
export const ON_TOPIC_SIMILARITY = 0.5;
/** Weights of the automatic sources: a site's own feed wins a merge over Wikipedia. */
export const WEIGHTS = { feed: 1.5, wikipedia: 1, gap: 1.2 } as const;

const DAY_MS = 86_400_000;
const CURSOR_KEY = "sources.cursor";
/** Wikipedia answers change slowly: reused for a week. */
const WIKIPEDIA_TTL_MS = 7 * DAY_MS;
const HOMEPAGE_TTL_MS = DAY_MS;

export interface AutoCollection {
  candidates: TopicCandidate[];
  reports: SourceReport[];
  /** Feeds added, and feeds dropped with the reason, during this collection. */
  added: ManagedSourceRecord[];
  dropped: Array<{ url: string; reason: string }>;
}

export interface AutoSources {
  /** Candidates from Wikipedia and the managed feeds, plus discovery of new feeds. Never throws. */
  collect(profile: EditorialProfile, excluded: string[]): Promise<AutoCollection>;
  /** The best Wikipedia page to ground a topic, skipping those `taken` refuses; undefined if none. */
  groundingPage(
    query: string,
    taken?: (url: string) => boolean
  ): Promise<WikipediaPage | undefined>;
  /**
   * Up to `count` Wikipedia pages to ground an article on `query` (ADR-064), leaving out the
   * addresses in `exclude`. Empty when the search fails.
   */
  groundingPages(query: string, count: number, exclude?: readonly string[]): Promise<string[]>;
  /** Which subject each text is about, null when none: keywords first, then embeddings. */
  classify(profile: EditorialProfile, texts: string[]): Promise<Array<string | null>>;
}

export interface AutoSourcesOptions {
  store: ManagedSourceStore;
  fetcher: PoliteFetcher;
  state: ServerStateStore;
  language: string;
  semantic?: SemanticIndex;
  logger: ILogger;
  clock: () => Date;
}

/** Words of a subject: its name counts double, so a generic word alone does not make a match. */
function vocabulary(subject: EditorialProfile["subjects"][number]) {
  const name = titleTokens(subject.name);
  const rest = new Set<string>();
  for (const value of [...subject.subtopics, ...subject.keywords]) {
    for (const token of titleTokens(value)) if (!name.has(token)) rest.add(token);
  }
  return { name, rest };
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export function createAutoSources(options: AutoSourcesOptions): AutoSources {
  const { store, fetcher, state, language, logger, clock } = options;

  async function classify(profile: EditorialProfile, texts: string[]) {
    const vocabularies = profile.subjects.map(vocabulary);
    const byWords = texts.map((text) => {
      const tokens = titleTokens(text);
      let best: { subject: string; score: number } | null = null;
      profile.subjects.forEach((subject, index) => {
        const { name, rest } = vocabularies[index]!;
        let score = 0;
        for (const token of tokens) score += name.has(token) ? 2 : rest.has(token) ? 1 : 0;
        if (score >= 2 && (!best || score > best.score)) best = { subject: subject.name, score };
      });
      return (best as { subject: string } | null)?.subject ?? null;
    });
    if (!options.semantic || byWords.every(Boolean)) return byWords;
    try {
      const references = profile.subjects.map((subject) =>
        [subject.name, ...subject.subtopics.slice(0, 5)].join(". ")
      );
      const pending = texts.flatMap((text, index) => (byWords[index] ? [] : [{ text, index }]));
      const scores = await options.semantic.similarities(
        pending.map((entry) => entry.text),
        references
      );
      pending.forEach((entry, row) => {
        const values = scores[row] ?? [];
        const best = values.indexOf(Math.max(...values));
        if (best >= 0 && values[best]! >= ON_TOPIC_SIMILARITY) {
          byWords[entry.index] = profile.subjects[best]!.name;
        }
      });
    } catch (error) {
      logger.warn("Topic relevance by meaning skipped: embeddings unavailable", {
        error: describe(error)
      });
    }
    return byWords;
  }

  async function search(query: string, limit: number): Promise<WikipediaPage[]> {
    const page = await fetcher.fetch(
      { url: wikipediaSearchUrl(language, query, limit) },
      { cacheTtlMs: WIKIPEDIA_TTL_MS }
    );
    return parseWikipediaSearch(page.body, language);
  }

  /** The next `count` (subject, subtopic) pairs, taken in turn across the subjects. */
  function nextQueries(profile: EditorialProfile, count: number) {
    const pairs: Array<{ subject: string; query: string }> = [];
    const longest = Math.max(...profile.subjects.map((subject) => subject.subtopics.length + 1));
    for (let index = 0; index < longest; index += 1) {
      for (const subject of profile.subjects) {
        const query = index === 0 ? subject.name : subject.subtopics[index - 1];
        if (query) pairs.push({ subject: subject.name, query });
      }
    }
    const cursor = (state.get<number>(CURSOR_KEY) ?? 0) % pairs.length;
    state.set(CURSOR_KEY, (cursor + count) % pairs.length, clock());
    return Array.from({ length: Math.min(count, pairs.length) }, (_, offset) => {
      return pairs[(cursor + offset) % pairs.length]!;
    });
  }

  async function fromWikipedia(
    profile: EditorialProfile,
    excluded: string[]
  ): Promise<{ candidates: TopicCandidate[]; report: SourceReport; seeds: WikipediaPage[] }> {
    const report: SourceReport = {
      name: "Wikipedia",
      type: "wikipedia",
      url: `https://${wikipediaHost(language)}`,
      status: "ok",
      count: 0,
      warnings: []
    };
    const candidates: TopicCandidate[] = [];
    const seeds: WikipediaPage[] = [];
    let failures = 0;
    const queries = nextQueries(profile, WIKIPEDIA_QUERIES_PER_COLLECTION);
    for (const { subject, query } of queries) {
      try {
        const pages = await search(query, WIKIPEDIA_RESULTS);
        if (pages[0]) seeds.push(pages[0]);
        // A search also returns pages that only mention the words: keep those on topic.
        const about = await classify(
          profile,
          pages.map((page) => `${page.title}. ${page.summary ?? ""}`)
        );
        pages.forEach((page, index) => {
          if (!about[index]) return;
          if (mentionsExcluded(`${page.title} ${page.summary ?? ""}`, excluded).length > 0) return;
          candidates.push({ ...page, source: "Wikipedia", weight: WEIGHTS.wikipedia, subject });
        });
      } catch (error) {
        failures += 1;
        report.warnings.push(`"${query}": ${describe(error)}`);
      }
    }
    if (failures > 0 && failures === queries.length) {
      report.status = "failed";
      report.error = { code: "wikipedia_unavailable", message: report.warnings[0] ?? "" };
    }
    report.count = candidates.length;
    return { candidates, report, seeds };
  }

  /** Reads one feed: its on-topic entries, and whether enough of them were on topic. */
  async function readFeed(profile: EditorialProfile, excluded: string[], url: string) {
    const page = await fetcher.fetch({ url });
    const entries = parseFeed(page.body, page.finalUrl);
    const subjects = await classify(
      profile,
      entries.map((entry) => `${entry.title}. ${entry.summary ?? ""}`)
    );
    const kept = entries.flatMap((entry, index) => {
      const subject = subjects[index];
      if (!subject) return [];
      if (mentionsExcluded(`${entry.title} ${entry.summary ?? ""}`, excluded).length > 0) return [];
      return [{ ...entry, subject }];
    });
    const share = entries.length === 0 ? 0 : kept.length / entries.length;
    return { entries, kept, onTopic: share >= ON_TOPIC_MIN_SHARE && kept.length > 0 };
  }

  async function fromFeeds(profile: EditorialProfile, excluded: string[], result: AutoCollection) {
    for (const source of store.list({ status: "active" })) {
      const report: SourceReport = {
        name: source.name,
        type: "feed",
        url: source.url,
        status: "ok",
        count: 0,
        warnings: []
      };
      try {
        const { kept, onTopic } = await readFeed(profile, excluded, source.url);
        const updated = store.recordRead(
          source.url,
          { ok: true, entries: kept.length, onTopic },
          clock()
        );
        report.count = kept.length;
        result.candidates.push(
          ...kept.map((entry) => ({ ...entry, source: source.name, weight: WEIGHTS.feed }))
        );
        if (updated.offTopic >= DROP_AFTER) {
          const reason = `Off topic in ${DROP_AFTER} collections in a row`;
          store.drop(source.url, reason, clock());
          result.dropped.push({ url: source.url, reason });
        }
      } catch (error) {
        report.status = "failed";
        report.error = {
          code: error instanceof FetchError ? error.code : "invalid_feed",
          message: describe(error)
        };
        const updated = store.recordRead(
          source.url,
          { ok: false, reason: describe(error) },
          clock()
        );
        if (updated.failures >= DROP_AFTER) {
          const reason = `Failed ${DROP_AFTER} times in a row: ${describe(error)}`;
          store.drop(source.url, reason, clock());
          result.dropped.push({ url: source.url, reason });
        }
      }
      result.reports.push(report);
    }
  }

  /** Looks at a site: its announced feed (or `/feed`), kept when it parses and is on topic. */
  async function examine(
    profile: EditorialProfile,
    excluded: string[],
    site: string,
    origin: string
  ): Promise<{ record: ManagedSourceRecord; entries: TopicCandidate[] }> {
    const reject = (reason: string) => ({
      entries: [],
      record: store.put(
        {
          url: site,
          kind: "site",
          name: new URL(site).hostname,
          site,
          subject: null,
          origin,
          status: "rejected",
          reason
        },
        clock()
      )
    });
    let feeds: Array<{ url: string; title?: string }> = [];
    let siteName = new URL(site).hostname.replace(/^www\./, "");
    try {
      const home = await fetcher.fetch(
        { url: `${site}/` },
        { robots: true, cacheTtlMs: HOMEPAGE_TTL_MS }
      );
      feeds = discoverFeedLinks(home.body, home.finalUrl);
      const title = /<title[^>]*>([^<]{1,120})<\/title>/i.exec(home.body)?.[1]?.trim();
      if (title) siteName = title.replace(/\s+/g, " ");
    } catch (error) {
      return reject(`Home page not readable: ${describe(error)}`);
    }
    if (feeds.length === 0) feeds = [{ url: `${site}/feed` }];
    for (const feed of feeds.slice(0, 2)) {
      if (store.get(feed.url)) continue;
      try {
        if (!(await fetcher.allowed(feed.url))) continue;
        const { entries, kept, onTopic } = await readFeed(profile, excluded, feed.url);
        if (entries.length < 3 || !onTopic) continue;
        const subjects = new Map<string, number>();
        for (const entry of kept)
          subjects.set(entry.subject, (subjects.get(entry.subject) ?? 0) + 1);
        const subject = [...subjects.entries()].sort((a, b) => b[1] - a[1])[0]![0];
        const record = store.put(
          {
            url: feed.url,
            kind: "feed",
            name: siteName,
            site,
            subject,
            origin,
            status: "active",
            entries: kept.length
          },
          clock()
        );
        return {
          record,
          entries: kept.map((entry) => ({ ...entry, source: siteName, weight: WEIGHTS.feed }))
        };
      } catch {
        // the next feed of the page, if any
      }
    }
    return reject("No feed on topic for the blog's subjects");
  }

  async function discover(
    profile: EditorialProfile,
    excluded: string[],
    seeds: WikipediaPage[],
    result: AutoCollection
  ) {
    const report: SourceReport = {
      name: "Feed discovery",
      type: "discovery",
      url: `https://${wikipediaHost(language)}`,
      status: "ok",
      count: 0,
      warnings: []
    };
    let budget = Math.min(
      SITES_PER_COLLECTION,
      MAX_ACTIVE_FEEDS - store.list({ status: "active" }).length
    );
    for (const seed of seeds) {
      if (budget <= 0) break;
      let sites: string[];
      try {
        const page = await fetcher.fetch(
          { url: wikipediaLinksUrl(language, seed.title) },
          { cacheTtlMs: WIKIPEDIA_TTL_MS }
        );
        sites = parseWikipediaLinks(page.body);
      } catch (error) {
        report.warnings.push(`Links of "${seed.title}": ${describe(error)}`);
        continue;
      }
      for (const site of sites) {
        if (budget <= 0) break;
        if (store.knowsSite(site)) continue;
        budget -= 1;
        const { record, entries } = await examine(
          profile,
          excluded,
          site,
          `wikipedia:${seed.title}`
        );
        if (record.status === "active") {
          result.added.push(record);
          result.candidates.push(...entries);
          report.count += 1;
        }
      }
    }
    result.reports.push(report);
  }

  return {
    classify,

    async collect(profile, excluded) {
      const result: AutoCollection = { candidates: [], reports: [], added: [], dropped: [] };
      try {
        const wikipedia = await fromWikipedia(profile, excluded);
        result.candidates.push(...wikipedia.candidates);
        result.reports.push(wikipedia.report);
        await fromFeeds(profile, excluded, result);
        if (store.list({ status: "active" }).length < MAX_ACTIVE_FEEDS) {
          await discover(profile, excluded, wikipedia.seeds, result);
        }
      } catch (error) {
        // Advice, never a reason to fail a collection.
        logger.warn("Automatic sources failed", { error: describe(error) });
      }
      for (const source of result.added) {
        logger.info("Feed discovered", { url: source.url, subject: source.subject });
      }
      for (const source of result.dropped) {
        logger.info("Feed dropped", source);
      }
      return result;
    },

    async groundingPages(query, count, exclude = []) {
      const skip = new Set(exclude.map((url) => url.replace(/\/+$/, "").toLowerCase()));
      try {
        const pages = await search(query, Math.max(count + 2, 5));
        return pages
          .map((page) => page.url)
          .filter((url) => !skip.has(url.replace(/\/+$/, "").toLowerCase()))
          .slice(0, count);
      } catch (error) {
        logger.warn("Wikipedia search for sources failed", { error: describe(error) });
        return [];
      }
    },
    async groundingPage(query, taken) {
      try {
        const pages = await search(query, 5);
        return pages.find((page) => foldText(page.title).length > 0 && !taken?.(page.url));
      } catch (error) {
        logger.warn("Wikipedia search failed", { error: describe(error) });
        return undefined;
      }
    }
  };
}
