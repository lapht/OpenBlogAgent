import type { Database } from "better-sqlite3";

import type { EncryptedValue } from "./crypto";

export interface StoredSecret extends EncryptedValue {
  name: string;
  updatedAt: string;
}

interface SecretRow {
  name: string;
  iv: string;
  tag: string;
  ciphertext: string;
  updated_at: string;
}

const mapRow = (row: SecretRow): StoredSecret => ({
  name: row.name,
  iv: row.iv,
  tag: row.tag,
  ciphertext: row.ciphertext,
  updatedAt: row.updated_at
});

/** Encrypted credentials (ADR-049). Holds ciphertext only; encryption happens in the caller. */
export class SecretStore {
  constructor(private readonly db: Database) {}

  list(): StoredSecret[] {
    return (this.db.prepare(`SELECT * FROM secrets ORDER BY name`).all() as SecretRow[]).map(
      mapRow
    );
  }

  count(): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM secrets`).get() as { n: number }).n;
  }

  put(name: string, value: EncryptedValue, now = new Date()): void {
    this.db
      .prepare(
        `INSERT INTO secrets (name, iv, tag, ciphertext, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET iv = excluded.iv, tag = excluded.tag,
           ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`
      )
      .run(name, value.iv, value.tag, value.ciphertext, now.toISOString());
  }

  delete(name: string): boolean {
    return this.db.prepare(`DELETE FROM secrets WHERE name = ?`).run(name).changes > 0;
  }

  /** Deletes every stored value (a lost key); returns how many. */
  deleteAll(): number {
    return this.db.prepare(`DELETE FROM secrets`).run().changes;
  }

  /** Replaces every value at once (key rotation): all or nothing. */
  replaceAll(values: Array<{ name: string; value: EncryptedValue; updatedAt: string }>): void {
    this.db.transaction(() => {
      for (const entry of values) {
        this.db
          .prepare(`UPDATE secrets SET iv = ?, tag = ?, ciphertext = ? WHERE name = ?`)
          .run(entry.value.iv, entry.value.tag, entry.value.ciphertext, entry.name);
      }
    })();
  }
}
