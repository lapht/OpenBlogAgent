import type { Database } from "better-sqlite3";

/** Who wrote a settings version. */
export type SettingsAuthor = "dashboard" | "cli" | "api" | "import";

export interface SettingsVersionRecord {
  id: number;
  /** Raw values of the runtime settings set in this version (validated before writing). */
  settings: Record<string, string>;
  createdAt: string;
  author: SettingsAuthor;
  note: string | null;
}

interface SettingsVersionRow {
  id: number;
  settings_json: string;
  created_at: string;
  author: SettingsAuthor;
  note: string | null;
}

const mapRow = (row: SettingsVersionRow): SettingsVersionRecord => ({
  id: row.id,
  settings: JSON.parse(row.settings_json) as Record<string, string>,
  createdAt: row.created_at,
  author: row.author,
  note: row.note
});

/**
 * Versions of the stored runtime settings (ADR-048). Append-only: the latest version is active,
 * older ones stay so that a run can be resumed with the settings it started with.
 */
export class SettingsStore {
  constructor(private readonly db: Database) {}

  /** Id of the active version, or null when nothing was ever stored. Cheap: called before each run. */
  latestId(): number | null {
    const row = this.db.prepare(`SELECT MAX(id) AS id FROM settings_versions`).get() as {
      id: number | null;
    };
    return row.id;
  }

  get(id: number): SettingsVersionRecord | null {
    const row = this.db.prepare(`SELECT * FROM settings_versions WHERE id = ?`).get(id) as
      SettingsVersionRow | undefined;
    return row ? mapRow(row) : null;
  }

  latest(): SettingsVersionRecord | null {
    const id = this.latestId();
    return id === null ? null : this.get(id);
  }

  /** Newest first. */
  list(limit = 20): SettingsVersionRecord[] {
    return (
      this.db
        .prepare(`SELECT * FROM settings_versions ORDER BY id DESC LIMIT ?`)
        .all(limit) as SettingsVersionRow[]
    ).map(mapRow);
  }

  create(params: {
    settings: Record<string, string>;
    author: SettingsAuthor;
    note?: string | null;
    now?: Date;
  }): SettingsVersionRecord {
    const createdAt = (params.now ?? new Date()).toISOString();
    const result = this.db
      .prepare(
        `INSERT INTO settings_versions (settings_json, created_at, author, note) VALUES (?, ?, ?, ?)`
      )
      .run(JSON.stringify(params.settings), createdAt, params.author, params.note ?? null);
    return this.get(Number(result.lastInsertRowid))!;
  }
}
