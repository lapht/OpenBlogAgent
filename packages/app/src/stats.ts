import { createHash, randomBytes } from "node:crypto";

import type { EnvSchema } from "@openblog/config";
import type { ILogger } from "@openblog/logger";
import type {
  PublishedArticleRow,
  ReferrerCategory,
  ServerStateStore,
  StatsStore
} from "@openblog/storage";

import {
  createSearchConsoleClient,
  type SearchConsoleClient,
  type SearchConsoleHttp
} from "./search-console";

const DAY_MS = 86_400_000;
/** The path the tracker answers on, the only one meant to be public (ADR-068). */
export const TRACKER_PATH_PREFIX = "/t/";
/** Days the performance and the weights look back on. */
export const STATS_PERIOD_DAYS = 28;
/** An article younger than this is not judged yet. */
const MIN_AGE_DAYS = 3;
/** Measured articles needed before any weight moves away from 1. */
export const MIN_ARTICLES_FOR_WEIGHTS = 5;
/** Articles of a group at which its weight has moved half way to what its numbers say. */
const SHRINK = 3;
export const WEIGHT_RANGE = { min: 0.5, max: 2 } as const;
/** A view of the same article from the same visitor is counted once in this window. */
const DEDUP_MS = 30 * 60_000;
/** Requests per visitor and minute beyond which nothing more is counted. */
const RATE_LIMIT_PER_MINUTE = 60;
/** Search Console data is complete after about two days: these days are read again daily. */
const SEARCH_DAYS = { from: 10, to: 2 } as const;
/** A query with at least this many impressions in the period and no article becomes a candidate. */
export const DEMAND_MIN_IMPRESSIONS = 20;
/** Candidates from search demand added per day at most. */
const DEMAND_PER_DAY = 3;
const SEARCH_KEY = "stats.searchConsole";
const WEIGHTS_KEY = "stats.weights";
const DEMAND_KEY = "stats.demandAt";
/** Refreshed at most this often. */
const REFRESH_MS = 20 * 3_600_000;

/** Fetchers and preview generators, not readers. */
const BOT_AGENT =
  /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|whatsapp|telegram|discord|skype|monitor|headless|lighthouse|pingdom|uptime|python|curl|wget|httpclient|okhttp|java\/|go-http|axios|node-fetch|undici|scrapy|feedly|feedfetcher|rss|validator/i;

/** A 1×1 transparent GIF. */
export const PIXEL_GIF = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64"
);

/** The pixel's address for a run, when the tracker is configured (ADR-068). */
export function trackerPixelUrl(config: EnvSchema, workflowId: string): string | undefined {
  const base = config.OPENBLOG_STATS_TRACKER_URL;
  return base ? `${base}${TRACKER_PATH_PREFIX}${workflowId}.gif` : undefined;
}

/** How subjects and article types have done on this blog; 1 is average (ADR-068). */
export interface PerformanceWeights {
  computedAt: string;
  /** Articles measured. */
  articles: number;
  subjects: Record<string, { weight: number; articles: number }>;
  types: Record<string, { weight: number; articles: number }>;
}

export interface ArticlePerformance {
  workflowId: string;
  title: string | null;
  url: string | null;
  subject: string | null;
  articleType: string | null;
  publishedAt: string;
  views: number;
  /** Views by where they came from (the tracker only). */
  byReferrer: Record<string, number>;
  clicks: number;
  impressions: number;
  /** Visits per day live in the period: tracker views, else search clicks. */
  rate: number;
}

/** What the dashboard's Performance page shows. */
export interface StatsReport {
  tracker: { enabled: boolean; pixelBase: string | null };
  searchConsole: {
    enabled: boolean;
    site: string | null;
    lastFetch: { at: string; rows: number; error: string | null } | null;
  };
  periodDays: number;
  articles: ArticlePerformance[];
  weights: PerformanceWeights | null;
  /** Queries the blog shows up for without an article on them. */
  opportunities: Array<{ query: string; impressions: number; clicks: number; position: number }>;
}

export interface ViewInput {
  workflowId: string;
  referer?: string;
  userAgent?: string;
  /** The client's address: only hashed in memory, never stored. */
  ip?: string;
  /** `prefetch` and `prerender` requests are not views. */
  purpose?: string;
}

export interface StatsService {
  readonly trackerEnabled: boolean;
  readonly searchConsoleEnabled: boolean;
  /** Counts a pixel request when it is a reader's first view in a while. Never throws. */
  recordView(input: ViewInput): { counted: boolean; reason?: string };
  /**
   * Once a day: reads Search Console, recomputes the weights and returns the queries that deserve
   * an article. Never throws.
   */
  ensure(): Promise<{ demand: Array<{ query: string; impressions: number }> }>;
  /** The latest weights, if there are enough statistics. */
  weights(): PerformanceWeights | null;
  report(): StatsReport;
  /** Checks the Search Console key and property without storing anything. */
  checkSearchConsole(): Promise<{ detail: string }>;
}

export interface StatsServiceOptions {
  config: EnvSchema;
  store: StatsStore;
  state: ServerStateStore;
  /** Titles of articles and queued candidates, to tell which queries have no article. */
  covered(): string[];
  /** Whether a query repeats one of `covered` (word overlap). */
  repeats(query: string, covered: string[]): boolean;
  http?: SearchConsoleHttp;
  logger: ILogger;
  clock: () => Date;
}

const day = (date: Date): string => date.toISOString().slice(0, 10);

/** Address without scheme, `www.`, query, fragment and trailing slash, for matching pages. */
export function pageKey(url: string): string | null {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.replace(/^www\./, "")}${parsed.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Weights per group from articles' rates (pure): the group's average rate over the overall one,
 * pulled towards 1 when the group has few articles, within `WEIGHT_RANGE`.
 */
export function groupWeights(
  articles: Array<{ key: string | null; rate: number }>
): Record<string, { weight: number; articles: number }> {
  const overall = articles.reduce((sum, entry) => sum + entry.rate, 0) / (articles.length || 1);
  const groups = new Map<string, number[]>();
  for (const { key, rate } of articles) {
    if (!key) continue;
    groups.set(key, [...(groups.get(key) ?? []), rate]);
  }
  const result: Record<string, { weight: number; articles: number }> = {};
  for (const [key, rates] of groups) {
    const mean = rates.reduce((sum, rate) => sum + rate, 0) / rates.length;
    const ratio = overall > 0 ? mean / overall : 1;
    const shrunk = 1 + (ratio - 1) * (rates.length / (rates.length + SHRINK));
    const weight = Math.min(WEIGHT_RANGE.max, Math.max(WEIGHT_RANGE.min, shrunk));
    result[key] = { weight: Math.round(weight * 100) / 100, articles: rates.length };
  }
  return result;
}

export function createStatsService(options: StatsServiceOptions): StatsService {
  const { config, store, state, logger, clock } = options;
  const trackerEnabled = Boolean(config.OPENBLOG_STATS_TRACKER_URL);
  const searchConsoleEnabled = Boolean(
    config.OPENBLOG_SEARCH_CONSOLE_SITE && config.OPENBLOG_SEARCH_CONSOLE_CREDENTIALS
  );

  // In memory only: a salted hash of address and browser, renewed daily, never stored.
  let salt = randomBytes(16);
  let saltDay = day(clock());
  const seen = new Map<string, number>();
  const rate = new Map<string, { minute: number; count: number }>();
  let urls: { at: number; byId: Map<string, string | null> } | undefined;

  const visitor = (input: ViewInput): string =>
    createHash("sha256")
      .update(salt)
      .update(input.ip ?? "")
      .update("\0")
      .update(input.userAgent ?? "")
      .digest("hex");

  function articleUrl(workflowId: string): string | null {
    const now = clock().getTime();
    if (!urls || now - urls.at > 5 * 60_000) {
      urls = {
        at: now,
        byId: new Map(store.publishedArticles(2000).map((row) => [row.workflowId, row.url]))
      };
    }
    return urls.byId.get(workflowId) ?? null;
  }

  /** Hosts of the articles published with an address. */
  function blogHosts(): Set<string> {
    articleUrl("");
    return new Set(
      [...(urls?.byId.values() ?? [])].flatMap((url) => {
        const host = hostOf(url);
        return host ? [host] : [];
      })
    );
  }

  function hostOf(url: string | null): string | null {
    if (!url || !/^https?:\/\//i.test(url)) return null;
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return null;
    }
  }

  function referrerOf(workflowId: string, referer: string | undefined): ReferrerCategory {
    if (!referer) return "unknown";
    let host: string;
    try {
      host = new URL(referer).hostname.replace(/^www\./, "");
    } catch {
      return "unknown";
    }
    const own = hostOf(articleUrl(workflowId));
    if (own) return host === own ? "blog" : "elsewhere";
    // A Markdown article has a file path, not an address: the blog is where the other articles
    // live, and with none known any page showing it counts as the blog.
    const known = blogHosts();
    return known.size === 0 || known.has(host) ? "blog" : "elsewhere";
  }

  function client(): SearchConsoleClient {
    return createSearchConsoleClient({
      site: config.OPENBLOG_SEARCH_CONSOLE_SITE!,
      credentials: config.OPENBLOG_SEARCH_CONSOLE_CREDENTIALS!,
      http: options.http,
      clock
    });
  }

  async function fetchSearchConsole(now: Date): Promise<void> {
    const last = state.get<{ at: string }>(SEARCH_KEY);
    if (last && now.getTime() - Date.parse(last.at) < REFRESH_MS) return;
    const days: string[] = [];
    for (let back = SEARCH_DAYS.from; back >= SEARCH_DAYS.to; back -= 1) {
      days.push(day(new Date(now.getTime() - back * DAY_MS)));
    }
    try {
      const rows = await client().query(days[0]!, days[days.length - 1]!);
      store.replaceSearchDays(days, rows);
      state.set(SEARCH_KEY, { at: now.toISOString(), rows: rows.length, error: null }, now);
      logger.info("Search Console read", { rows: rows.length, from: days[0] });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      state.set(SEARCH_KEY, { at: now.toISOString(), rows: 0, error: message }, now);
      logger.warn("Search Console could not be read", { error: message });
    }
  }

  function performance(now: Date): ArticlePerformance[] {
    const since = day(new Date(now.getTime() - STATS_PERIOD_DAYS * DAY_MS));
    const views = store.viewsSince(since);
    const search = new Map<string, { clicks: number; impressions: number }>();
    for (const row of store.searchByPageSince(since)) {
      const key = pageKey(row.page);
      if (!key) continue;
      const entry = search.get(key) ?? { clicks: 0, impressions: 0 };
      entry.clicks += row.clicks;
      entry.impressions += row.impressions;
      search.set(key, entry);
    }
    return store.publishedArticles(500).map((row: PublishedArticleRow) => {
      const tracked = views.get(row.workflowId);
      const found = (row.url && search.get(pageKey(row.url) ?? "")) || undefined;
      const live = (now.getTime() - Date.parse(row.publishedAt)) / DAY_MS;
      const daysCounted = Math.max(1, Math.min(STATS_PERIOD_DAYS, live));
      const visits = trackerEnabled ? (tracked?.views ?? 0) : (found?.clicks ?? 0);
      return {
        ...row,
        views: tracked?.views ?? 0,
        byReferrer: tracked?.byReferrer ?? {},
        clicks: found?.clicks ?? 0,
        impressions: found?.impressions ?? 0,
        rate: Math.round((visits / daysCounted) * 1000) / 1000
      };
    });
  }

  function computeWeights(now: Date): PerformanceWeights | null {
    if (!trackerEnabled && !searchConsoleEnabled) return null;
    const measured = performance(now).filter(
      (article) => now.getTime() - Date.parse(article.publishedAt) >= MIN_AGE_DAYS * DAY_MS
    );
    const total = measured.reduce((sum, article) => sum + article.rate, 0);
    if (measured.length < MIN_ARTICLES_FOR_WEIGHTS || total === 0) return null;
    return {
      computedAt: now.toISOString(),
      articles: measured.length,
      subjects: groupWeights(
        measured.map((article) => ({ key: article.subject, rate: article.rate }))
      ),
      types: groupWeights(
        measured.map((article) => ({ key: article.articleType, rate: article.rate }))
      )
    };
  }

  function opportunities(now: Date) {
    if (!searchConsoleEnabled) return [];
    const since = day(new Date(now.getTime() - STATS_PERIOD_DAYS * DAY_MS));
    const covered = options.covered();
    return store
      .searchQueriesSince(since, 200)
      .filter(
        (row) =>
          row.impressions >= DEMAND_MIN_IMPRESSIONS &&
          row.query.trim().split(/\s+/).length >= 2 &&
          !options.repeats(row.query, covered)
      )
      .slice(0, 20)
      .map((row) => ({ ...row, position: Math.round(row.position * 10) / 10 }));
  }

  return {
    trackerEnabled,
    searchConsoleEnabled,

    recordView(input) {
      if (!trackerEnabled) return { counted: false, reason: "tracker off" };
      const now = clock();
      if (day(now) !== saltDay) {
        salt = randomBytes(16);
        saltDay = day(now);
        seen.clear();
        rate.clear();
      }
      if (/prefetch|prerender/i.test(input.purpose ?? "")) {
        return { counted: false, reason: "prefetch" };
      }
      if (!input.userAgent || BOT_AGENT.test(input.userAgent)) {
        return { counted: false, reason: "bot" };
      }
      const who = visitor(input);
      const minute = Math.floor(now.getTime() / 60_000);
      const bucket = rate.get(who);
      const count = bucket && bucket.minute === minute ? bucket.count + 1 : 1;
      rate.set(who, { minute, count });
      if (count > RATE_LIMIT_PER_MINUTE) return { counted: false, reason: "rate_limited" };
      const key = `${who}:${input.workflowId}`;
      const last = seen.get(key);
      if (last !== undefined && now.getTime() - last < DEDUP_MS) {
        return { counted: false, reason: "repeat" };
      }
      try {
        if (!store.isPublished(input.workflowId)) return { counted: false, reason: "unknown" };
        seen.set(key, now.getTime());
        if (seen.size > 100_000) seen.clear();
        if (rate.size > 100_000) rate.clear();
        store.addView(input.workflowId, day(now), referrerOf(input.workflowId, input.referer));
        return { counted: true };
      } catch (error) {
        logger.warn("A view could not be counted", {
          error: error instanceof Error ? error.message : String(error)
        });
        return { counted: false, reason: "error" };
      }
    },

    async ensure() {
      const now = clock();
      try {
        if (searchConsoleEnabled) await fetchSearchConsole(now);
        const weights = computeWeights(now);
        state.set(WEIGHTS_KEY, weights, now);
        const lastDemand = state.get<string>(DEMAND_KEY);
        if (
          !searchConsoleEnabled ||
          (lastDemand && now.getTime() - Date.parse(lastDemand) < REFRESH_MS)
        ) {
          return { demand: [] };
        }
        state.set(DEMAND_KEY, now.toISOString(), now);
        return {
          demand: opportunities(now)
            .slice(0, DEMAND_PER_DAY)
            .map((row) => ({ query: row.query, impressions: row.impressions }))
        };
      } catch (error) {
        logger.warn("Statistics could not be refreshed", {
          error: error instanceof Error ? error.message : String(error)
        });
        return { demand: [] };
      }
    },

    weights: () => state.get<PerformanceWeights | null>(WEIGHTS_KEY) ?? null,

    report() {
      const now = clock();
      const articles = performance(now).sort(
        (a, b) => b.rate - a.rate || b.impressions - a.impressions
      );
      return {
        tracker: {
          enabled: trackerEnabled,
          pixelBase: config.OPENBLOG_STATS_TRACKER_URL
            ? `${config.OPENBLOG_STATS_TRACKER_URL}${TRACKER_PATH_PREFIX}`
            : null
        },
        searchConsole: {
          enabled: searchConsoleEnabled,
          site: config.OPENBLOG_SEARCH_CONSOLE_SITE ?? null,
          lastFetch:
            state.get<{ at: string; rows: number; error: string | null }>(SEARCH_KEY) ?? null
        },
        periodDays: STATS_PERIOD_DAYS,
        articles,
        weights: state.get<PerformanceWeights | null>(WEIGHTS_KEY) ?? null,
        opportunities: opportunities(now)
      };
    },

    async checkSearchConsole() {
      if (!searchConsoleEnabled) throw new Error("Search Console is not configured");
      return client().check();
    }
  };
}
