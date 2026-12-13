import type { Database } from "better-sqlite3";

/** A post that is live on the blog, as the publisher listed it (ADR-065). */
export interface SitePostRecord {
  publisherId: string;
  postId: string;
  url: string;
  title: string;
  slug: string | null;
  excerpt: string | null;
  publishedAt: string | null;
  syncedAt: string;
}

/** The outcome of the latest read of a publisher's posts. */
export interface SiteSyncRecord {
  publisherId: string;
  syncedAt: string;
  /** Posts kept by the latest successful read. */
  posts: number;
  /** Why the latest read failed; null when it succeeded. */
  error: string | null;
}

interface PostRow {
  publisher_id: string;
  post_id: string;
  url: string;
  title: string;
  slug: string | null;
  excerpt: string | null;
  published_at: string | null;
  synced_at: string;
}

/**
 * The blog's live posts, including the ones written before OpenBlogAgent. Each successful read
 * replaces a publisher's whole list, so a post taken down stops being linkable.
 */
export class SitePostStore {
  constructor(private readonly db: Database) {}

  replace(
    publisherId: string,
    posts: Array<Omit<SitePostRecord, "publisherId" | "syncedAt">>,
    now = new Date()
  ): void {
    const syncedAt = now.toISOString();
    const insert = this.db.prepare(
      `INSERT OR REPLACE INTO site_posts
         (publisher_id, post_id, url, title, slug, excerpt, published_at, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM site_posts WHERE publisher_id = ?").run(publisherId);
      for (const post of posts) {
        insert.run(
          publisherId,
          post.postId,
          post.url,
          post.title,
          post.slug,
          post.excerpt,
          post.publishedAt,
          syncedAt
        );
      }
      this.recordSync(publisherId, syncedAt, posts.length, null);
    })();
  }

  /** Records a failed read; the posts of the previous read stay. */
  recordFailure(publisherId: string, error: string, now = new Date()): void {
    this.recordSync(publisherId, now.toISOString(), this.count(publisherId), error);
  }

  /** Live posts, newest first; only those of `publisherId` when given. */
  list(options: { publisherId?: string; limit?: number } = {}): SitePostRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM site_posts
         WHERE (? IS NULL OR publisher_id = ?)
         ORDER BY published_at DESC, rowid ASC
         LIMIT ?`
      )
      .all(
        options.publisherId ?? null,
        options.publisherId ?? null,
        options.limit ?? 1000
      ) as PostRow[];
    return rows.map((row) => ({
      publisherId: row.publisher_id,
      postId: row.post_id,
      url: row.url,
      title: row.title,
      slug: row.slug,
      excerpt: row.excerpt,
      publishedAt: row.published_at,
      syncedAt: row.synced_at
    }));
  }

  count(publisherId?: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM site_posts WHERE (? IS NULL OR publisher_id = ?)")
      .get(publisherId ?? null, publisherId ?? null) as { count: number };
    return row.count;
  }

  lastSync(publisherId: string): SiteSyncRecord | null {
    const row = this.db
      .prepare("SELECT * FROM site_syncs WHERE publisher_id = ?")
      .get(publisherId) as
      { publisher_id: string; synced_at: string; posts: number; error: string | null } | undefined;
    return row
      ? {
          publisherId: row.publisher_id,
          syncedAt: row.synced_at,
          posts: row.posts,
          error: row.error
        }
      : null;
  }

  private recordSync(publisherId: string, syncedAt: string, posts: number, error: string | null) {
    this.db
      .prepare(
        `INSERT INTO site_syncs (publisher_id, synced_at, posts, error) VALUES (?, ?, ?, ?)
         ON CONFLICT (publisher_id) DO UPDATE SET
           synced_at = excluded.synced_at, posts = excluded.posts, error = excluded.error`
      )
      .run(publisherId, syncedAt, posts, error);
  }
}
