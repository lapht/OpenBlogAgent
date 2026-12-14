import type { Database } from "better-sqlite3";

/** Where a tracked view came from, as far as a pixel can tell (ADR-068). */
export type ReferrerCategory = "blog" | "elsewhere" | "unknown";

/** One row of Search Console's search analytics: a query that showed a page on a day. */
export interface SearchStatRow {
  day: string;
  page: string;
  query: string;
  clicks: number;
  impressions: number;
  position: number;
}

/** A live article with what is needed to judge how it does. */
export interface PublishedArticleRow {
  workflowId: string;
  title: string | null;
  url: string | null;
  publishedAt: string;
  subject: string | null;
  articleType: string | null;
}

/** Statistics per article, kept as daily counts only: no visitor, address or cookie (ADR-068). */
export class StatsStore {
  constructor(private readonly db: Database) {}

  /** Whether a run is published: only those are counted. */
  isPublished(workflowId: string): boolean {
    return Boolean(
      this.db
        .prepare("SELECT 1 FROM workflows WHERE id = ? AND status = 'published'")
        .get(workflowId)
    );
  }

  /** Counts one view of an article on `day` (YYYY-MM-DD). */
  addView(workflowId: string, day: string, referrer: ReferrerCategory): void {
    this.db
      .prepare(
        `INSERT INTO page_views (workflow_id, day, referrer, views) VALUES (?, ?, ?, 1)
         ON CONFLICT (workflow_id, day, referrer) DO UPDATE SET views = views + 1`
      )
      .run(workflowId, day, referrer);
  }

  /** Views per article since `day`, with their split by referrer. */
  viewsSince(day: string): Map<string, { views: number; byReferrer: Record<string, number> }> {
    const rows = this.db
      .prepare(
        `SELECT workflow_id, referrer, SUM(views) AS views FROM page_views
         WHERE day >= ? GROUP BY workflow_id, referrer`
      )
      .all(day) as Array<{ workflow_id: string; referrer: string; views: number }>;
    const result = new Map<string, { views: number; byReferrer: Record<string, number> }>();
    for (const row of rows) {
      const entry = result.get(row.workflow_id) ?? { views: 0, byReferrer: {} };
      entry.views += row.views;
      entry.byReferrer[row.referrer] = row.views;
      result.set(row.workflow_id, entry);
    }
    return result;
  }

  /** Replaces the Search Console rows of the days covered by `rows` (`days` lists them all). */
  replaceSearchDays(days: string[], rows: SearchStatRow[]): void {
    const remove = this.db.prepare("DELETE FROM search_stats WHERE day = ?");
    const insert = this.db.prepare(
      `INSERT OR REPLACE INTO search_stats (day, page, query, clicks, impressions, position)
       VALUES (@day, @page, @query, @clicks, @impressions, @position)`
    );
    this.db.transaction(() => {
      for (const day of days) remove.run(day);
      for (const row of rows) insert.run(row);
    })();
  }

  /** Search Console totals per page since `day`. */
  searchByPageSince(day: string): Array<{ page: string; clicks: number; impressions: number }> {
    return this.db
      .prepare(
        `SELECT page, SUM(clicks) AS clicks, SUM(impressions) AS impressions FROM search_stats
         WHERE day >= ? GROUP BY page`
      )
      .all(day) as Array<{ page: string; clicks: number; impressions: number }>;
  }

  /** Search Console queries since `day`, most impressions first. */
  searchQueriesSince(
    day: string,
    limit = 100
  ): Array<{ query: string; clicks: number; impressions: number; position: number }> {
    return this.db
      .prepare(
        `SELECT query, SUM(clicks) AS clicks, SUM(impressions) AS impressions,
                SUM(position * impressions) / MAX(SUM(impressions), 1) AS position
         FROM search_stats WHERE day >= ? GROUP BY query ORDER BY impressions DESC, query LIMIT ?`
      )
      .all(day, limit) as Array<{
      query: string;
      clicks: number;
      impressions: number;
      position: number;
    }>;
  }

  /** The latest day Search Console rows are stored for; null when none. */
  latestSearchDay(): string | null {
    const row = this.db.prepare("SELECT MAX(day) AS day FROM search_stats").get() as {
      day: string | null;
    };
    return row.day;
  }

  /** Published articles with their address, subject (from the candidate) and type (from the brief). */
  publishedArticles(limit = 500): PublishedArticleRow[] {
    const rows = this.db
      .prepare(
        `SELECT w.id AS workflow_id, a.title AS title, a.publish_remote_url AS url,
                COALESCE(w.completed_at, w.updated_at) AS published_at,
                c.subject AS subject, w.metadata_json AS metadata_json
         FROM workflows w
         JOIN articles a ON a.workflow_id = w.id
         LEFT JOIN topic_candidates c ON c.workflow_id = w.id
         WHERE w.status = 'published'
         ORDER BY published_at DESC LIMIT ?`
      )
      .all(limit) as Array<{
      workflow_id: string;
      title: string | null;
      url: string | null;
      published_at: string;
      subject: string | null;
      metadata_json: string | null;
    }>;
    return rows.map((row) => {
      let articleType: string | null = null;
      try {
        const metadata = row.metadata_json
          ? (JSON.parse(row.metadata_json) as { brief?: { articleType?: unknown } })
          : {};
        articleType =
          typeof metadata.brief?.articleType === "string" ? metadata.brief.articleType : null;
      } catch {
        articleType = null;
      }
      return {
        workflowId: row.workflow_id,
        title: row.title,
        url: row.url,
        publishedAt: row.published_at,
        subject: row.subject,
        articleType
      };
    });
  }
}
