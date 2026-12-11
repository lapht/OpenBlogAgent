import type { Database } from "better-sqlite3";

import { editorialProfileSchema, type EditorialProfile } from "@openblog/types";

/** One generated version of the editorial profile (ADR-060). */
export interface ProfileRecord {
  version: number;
  profile: EditorialProfile;
  /** Hash of the settings it was built from; a different one means it must be rebuilt. */
  fingerprint: string;
  /** The model that wrote it. */
  model: string | null;
  usage: { totalTokens: number; costUsd: number };
  /** Why it was built: `created`, `settings_changed`, `refresh` or `requested`. */
  reason: string;
  createdAt: string;
}

interface ProfileRow {
  id: number;
  profile_json: string;
  fingerprint: string;
  model: string | null;
  total_tokens: number;
  cost_usd: number;
  reason: string;
  created_at: string;
}

const mapRow = (row: ProfileRow): ProfileRecord => ({
  version: row.id,
  // Parsed again, so a row written by an older release still has every default.
  profile: editorialProfileSchema.parse(JSON.parse(row.profile_json)),
  fingerprint: row.fingerprint,
  model: row.model,
  usage: { totalTokens: row.total_tokens, costUsd: row.cost_usd },
  reason: row.reason,
  createdAt: row.created_at
});

/** Every version of the editorial profile; the newest is the one in use. */
export class ProfileStore {
  constructor(private readonly db: Database) {}

  latest(): ProfileRecord | null {
    const row = this.db
      .prepare("SELECT * FROM editorial_profiles ORDER BY id DESC LIMIT 1")
      .get() as ProfileRow | undefined;
    return row ? mapRow(row) : null;
  }

  /** Newest first. */
  history(limit = 10): ProfileRecord[] {
    return (
      this.db
        .prepare("SELECT * FROM editorial_profiles ORDER BY id DESC LIMIT ?")
        .all(limit) as ProfileRow[]
    ).map(mapRow);
  }

  save(entry: Omit<ProfileRecord, "version" | "createdAt">, now: Date = new Date()): ProfileRecord {
    const result = this.db
      .prepare(
        `INSERT INTO editorial_profiles
           (profile_json, fingerprint, model, total_tokens, cost_usd, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        JSON.stringify(entry.profile),
        entry.fingerprint,
        entry.model,
        entry.usage.totalTokens,
        entry.usage.costUsd,
        entry.reason,
        now.toISOString()
      );
    return { ...entry, version: Number(result.lastInsertRowid), createdAt: now.toISOString() };
  }
}
