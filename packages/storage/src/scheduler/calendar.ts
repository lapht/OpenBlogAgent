import type { Database } from "better-sqlite3";

/**
 * Where an article of the publishing calendar is (ADR-067): `ready` waits for a slot, `scheduled`
 * was handed to a target that puts it live at its slot, `published` is live, `reverted` failed the
 * post-publish check and waits for a person, `discarded` was dropped (stale news, or a person acted).
 */
export type CalendarEntryStatus = "ready" | "scheduled" | "published" | "reverted" | "discarded";

export interface CalendarEntry {
  workflowId: string;
  candidateId: string | null;
  title: string | null;
  /** A news article: it takes the first slot and goes stale. */
  news: boolean;
  /** When the news happened (the source's date, else when it was found); null for evergreen. */
  newsDate: string | null;
  readyAt: string;
  /** The slot it took; null while `ready`. */
  slotAt: string | null;
  status: CalendarEntryStatus;
  /** The post's address once sent, when the target has one. */
  link: string | null;
  /** Why it was discarded or why its last publish failed. */
  detail: string | null;
  updatedAt: string;
}

interface CalendarRow {
  workflow_id: string;
  candidate_id: string | null;
  title: string | null;
  news: number;
  news_date: string | null;
  ready_at: string;
  slot_at: string | null;
  status: CalendarEntryStatus;
  link: string | null;
  detail: string | null;
  updated_at: string;
}

const mapRow = (row: CalendarRow): CalendarEntry => ({
  workflowId: row.workflow_id,
  candidateId: row.candidate_id,
  title: row.title,
  news: row.news === 1,
  newsDate: row.news_date,
  readyAt: row.ready_at,
  slotAt: row.slot_at,
  status: row.status,
  link: row.link,
  detail: row.detail,
  updatedAt: row.updated_at
});

/** The articles of the publishing calendar and the slots they took (ADR-067). */
export class CalendarStore {
  constructor(private readonly db: Database) {}

  /** Adds a ready article; adding it again changes nothing. */
  add(
    entry: Pick<CalendarEntry, "workflowId" | "candidateId" | "title" | "news" | "newsDate">,
    now: Date = new Date()
  ): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO calendar_entries
           (workflow_id, candidate_id, title, news, news_date, ready_at, slot_at, status, link, detail, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, 'ready', NULL, NULL, ?)`
      )
      .run(
        entry.workflowId,
        entry.candidateId,
        entry.title,
        entry.news ? 1 : 0,
        entry.newsDate,
        now.toISOString(),
        now.toISOString()
      );
  }

  get(workflowId: string): CalendarEntry | null {
    const row = this.db
      .prepare("SELECT * FROM calendar_entries WHERE workflow_id = ?")
      .get(workflowId) as CalendarRow | undefined;
    return row ? mapRow(row) : null;
  }

  /** Entries with these statuses, by slot (unassigned last) then readiness. */
  list(statuses: readonly CalendarEntryStatus[], limit = 100): CalendarEntry[] {
    if (statuses.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT * FROM calendar_entries WHERE status IN (${statuses.map(() => "?").join(", ")})
         ORDER BY slot_at IS NULL, slot_at, ready_at, rowid LIMIT ?`
      )
      .all(...statuses, limit) as CalendarRow[];
    return rows.map(mapRow);
  }

  /** The latest entries that took a slot, newest slot first. */
  recent(limit = 10): CalendarEntry[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM calendar_entries WHERE status IN ('published', 'reverted')
         ORDER BY slot_at DESC, rowid DESC LIMIT ?`
      )
      .all(limit) as CalendarRow[];
    return rows.map(mapRow);
  }

  /** The slots taken from `since` on (scheduled, published or reverted entries). */
  takenSlots(since: Date): string[] {
    const rows = this.db
      .prepare(
        `SELECT slot_at FROM calendar_entries
         WHERE slot_at IS NOT NULL AND slot_at >= ? AND status IN ('scheduled', 'published', 'reverted')`
      )
      .all(since.toISOString()) as Array<{ slot_at: string }>;
    return rows.map((row) => row.slot_at);
  }

  /** Moves an entry on, with its slot, address and note when given. */
  update(
    workflowId: string,
    change: {
      status?: CalendarEntryStatus;
      slotAt?: string | null;
      link?: string | null;
      detail?: string | null;
    },
    now: Date = new Date()
  ): void {
    const current = this.get(workflowId);
    if (!current) return;
    this.db
      .prepare(
        `UPDATE calendar_entries SET status = ?, slot_at = ?, link = ?, detail = ?, updated_at = ?
         WHERE workflow_id = ?`
      )
      .run(
        change.status ?? current.status,
        change.slotAt === undefined ? current.slotAt : change.slotAt,
        change.link === undefined ? current.link : change.link,
        change.detail === undefined ? current.detail : change.detail,
        now.toISOString(),
        workflowId
      );
  }
}
