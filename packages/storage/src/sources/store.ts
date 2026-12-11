import type { Database } from "better-sqlite3";

/**
 * A source the agent found by itself (ADR-061): a feed it reads, or a site it looked at and turned
 * down (kept so it is not looked at again too soon).
 */
export interface ManagedSourceRecord {
  /** The feed's address; for a site turned down, its origin. */
  url: string;
  kind: "feed" | "site";
  name: string;
  /** Origin of the site. */
  site: string;
  /** The profile subject it was found for. */
  subject: string | null;
  /** Where it was found, e.g. `wikipedia:Pellicola fotografica`. */
  origin: string;
  /** `active`: read at every collection; `dropped`: pruned; `rejected`: never kept. */
  status: "active" | "dropped" | "rejected";
  /** Consecutive failed reads. */
  failures: number;
  /** Consecutive collections where too few entries were on topic. */
  offTopic: number;
  /** Entries kept at the last successful read. */
  entries: number;
  reason: string | null;
  lastCheckedAt: string | null;
  lastOkAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface Row {
  url: string;
  kind: ManagedSourceRecord["kind"];
  name: string;
  site: string;
  subject: string | null;
  origin: string;
  status: ManagedSourceRecord["status"];
  failures: number;
  off_topic: number;
  entries: number;
  reason: string | null;
  last_checked_at: string | null;
  last_ok_at: string | null;
  created_at: string;
  updated_at: string;
}

const mapRow = (row: Row): ManagedSourceRecord => ({
  url: row.url,
  kind: row.kind,
  name: row.name,
  site: row.site,
  subject: row.subject,
  origin: row.origin,
  status: row.status,
  failures: row.failures,
  offTopic: row.off_topic,
  entries: row.entries,
  reason: row.reason,
  lastCheckedAt: row.last_checked_at,
  lastOkAt: row.last_ok_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at
});

/** The sources the agent manages; the user's sources file stays apart. */
export class ManagedSourceStore {
  constructor(private readonly db: Database) {}

  list(filter: { status?: ManagedSourceRecord["status"] } = {}): ManagedSourceRecord[] {
    const rows = (
      filter.status
        ? this.db
            .prepare("SELECT * FROM managed_sources WHERE status = ? ORDER BY created_at, url")
            .all(filter.status)
        : this.db.prepare("SELECT * FROM managed_sources ORDER BY created_at, url").all()
    ) as Row[];
    return rows.map(mapRow);
  }

  get(url: string): ManagedSourceRecord | null {
    const row = this.db.prepare("SELECT * FROM managed_sources WHERE url = ?").get(url) as
      Row | undefined;
    return row ? mapRow(row) : null;
  }

  /** Whether a feed of this site is stored (any status) or the site itself was looked at. */
  knowsSite(site: string): ManagedSourceRecord | null {
    const row = this.db
      .prepare("SELECT * FROM managed_sources WHERE site = ? ORDER BY updated_at DESC LIMIT 1")
      .get(site) as Row | undefined;
    return row ? mapRow(row) : null;
  }

  /** Inserts or replaces a source. */
  put(
    entry: Pick<
      ManagedSourceRecord,
      "url" | "kind" | "name" | "site" | "subject" | "origin" | "status"
    > &
      Partial<Pick<ManagedSourceRecord, "entries" | "reason">>,
    now: Date = new Date()
  ): ManagedSourceRecord {
    const at = now.toISOString();
    this.db
      .prepare(
        `INSERT INTO managed_sources
           (url, kind, name, site, subject, origin, status, failures, off_topic, entries, reason,
            last_checked_at, last_ok_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (url) DO UPDATE SET
           kind = excluded.kind, name = excluded.name, site = excluded.site,
           subject = excluded.subject, origin = excluded.origin, status = excluded.status,
           failures = 0, off_topic = 0, entries = excluded.entries, reason = excluded.reason,
           last_checked_at = excluded.last_checked_at, last_ok_at = excluded.last_ok_at,
           updated_at = excluded.updated_at`
      )
      .run(
        entry.url,
        entry.kind,
        entry.name,
        entry.site,
        entry.subject,
        entry.origin,
        entry.status,
        entry.entries ?? 0,
        entry.reason ?? null,
        at,
        entry.status === "active" ? at : null,
        at,
        at
      );
    return this.get(entry.url)!;
  }

  /** Records a read: a success resets the failures, and an off-topic one counts a strike. */
  recordRead(
    url: string,
    outcome: { ok: true; entries: number; onTopic: boolean } | { ok: false; reason: string },
    now: Date = new Date()
  ): ManagedSourceRecord {
    const at = now.toISOString();
    if (outcome.ok) {
      this.db
        .prepare(
          `UPDATE managed_sources SET failures = 0, entries = ?, last_checked_at = ?, last_ok_at = ?,
             off_topic = CASE WHEN ? THEN 0 ELSE off_topic + 1 END, updated_at = ?
           WHERE url = ?`
        )
        .run(outcome.entries, at, at, outcome.onTopic ? 1 : 0, at, url);
    } else {
      this.db
        .prepare(
          `UPDATE managed_sources SET failures = failures + 1, reason = ?, last_checked_at = ?,
             updated_at = ?
           WHERE url = ?`
        )
        .run(outcome.reason, at, at, url);
    }
    return this.get(url)!;
  }

  /** Stops reading a source, with the reason. */
  drop(url: string, reason: string, now: Date = new Date()): void {
    this.db
      .prepare(
        "UPDATE managed_sources SET status = 'dropped', reason = ?, updated_at = ? WHERE url = ?"
      )
      .run(reason, now.toISOString(), url);
  }
}
