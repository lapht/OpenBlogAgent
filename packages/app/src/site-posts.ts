import type { EnvSchema } from "@openblog/config";
import type { ILogger } from "@openblog/logger";
import type { SitePost } from "@openblog/publishers";
import type { SitePostRecord, SitePostStore, SiteSyncRecord } from "@openblog/storage";

/** How often the scheduler reads the blog's posts again (ADR-065). */
export const SITE_SYNC_INTERVAL_HOURS = 24;

/** Links offered to the writer: the setting, or 3 with the autopilot and none without (ADR-065). */
export function internalLinksMax(config: EnvSchema): number {
  return config.OPENBLOG_INTERNAL_LINKS_MAX ?? (config.OPENBLOG_AUTOPILOT ? 3 : 0);
}

export interface SiteSyncResult {
  status: "synced" | "unsupported" | "failed";
  publisherId: string;
  /** Live posts kept (the previous ones after a failure). */
  posts: number;
  error?: string;
}

export interface SitePostService {
  /** Reads the blog's live posts from the default publisher and replaces the stored list. */
  sync(): Promise<SiteSyncResult>;
  /** Syncs when the last read is older than a day; never throws. */
  ensure(): Promise<SiteSyncResult | null>;
  /** The latest read and how many posts are stored. */
  status(): { publisherId: string; posts: number; lastSync: SiteSyncRecord | null };
  /** The stored live posts, newest first. */
  list(limit?: number): SitePostRecord[];
}

export interface SitePostServiceOptions {
  publisherId: string;
  store: SitePostStore;
  /** The default publisher's live posts; null when it cannot list them (Markdown). */
  listLivePosts(): Promise<SitePost[] | null>;
  logger: ILogger;
  clock?: () => Date;
}

/**
 * The blog's live posts, its older ones included, kept in the store so internal links can point
 * to them (ADR-065). A failed read keeps the previous list.
 */
export function createSitePostService(options: SitePostServiceOptions): SitePostService {
  const { publisherId, store, logger } = options;
  const clock = options.clock ?? (() => new Date());

  const sync = async (): Promise<SiteSyncResult> => {
    try {
      const posts = await options.listLivePosts();
      if (!posts) {
        return { status: "unsupported", publisherId, posts: 0 };
      }
      store.replace(
        publisherId,
        posts.map((post) => ({
          postId: post.id,
          url: post.url,
          title: post.title,
          slug: post.slug,
          excerpt: post.excerpt,
          publishedAt: post.publishedAt
        })),
        clock()
      );
      logger.info("Blog posts read", { publisherId, posts: posts.length });
      return { status: "synced", publisherId, posts: posts.length };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      store.recordFailure(publisherId, message, clock());
      logger.warn("Blog posts could not be read; the previous list stays", {
        publisherId,
        error: message
      });
      return { status: "failed", publisherId, posts: store.count(publisherId), error: message };
    }
  };

  return {
    sync,
    async ensure() {
      const last = store.lastSync(publisherId);
      const age = last ? clock().getTime() - Date.parse(last.syncedAt) : Infinity;
      if (age < SITE_SYNC_INTERVAL_HOURS * 3_600_000) return null;
      return sync();
    },
    list(limit = 1000) {
      return store.list({ publisherId, limit });
    },
    status() {
      return {
        publisherId,
        posts: store.count(publisherId),
        lastSync: store.lastSync(publisherId)
      };
    }
  };
}
