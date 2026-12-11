import type { Database } from "better-sqlite3";

/** Server-wide values (ADR-056), JSON-encoded: the password hash, learned hosts, setup progress. */
export class ServerStateStore {
  constructor(private readonly db: Database) {}

  get<T>(key: string): T | undefined {
    const row = this.db.prepare("SELECT value FROM server_state WHERE key = ?").get(key) as
      { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : undefined;
  }

  set(key: string, value: unknown, now: Date = new Date()): void {
    this.db
      .prepare(
        `INSERT INTO server_state (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, JSON.stringify(value), now.toISOString());
  }

  delete(key: string): void {
    this.db.prepare("DELETE FROM server_state WHERE key = ?").run(key);
  }

  createSession(tokenHash: string, expiresAt: Date, now: Date = new Date()): void {
    this.db
      .prepare(
        "INSERT INTO sessions (token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?)"
      )
      .run(tokenHash, now.toISOString(), now.toISOString(), expiresAt.toISOString());
  }

  /** The session if it exists and has not expired; expired ones are deleted on the way. */
  findSession(tokenHash: string, now: Date = new Date()): { expiresAt: string } | undefined {
    this.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now.toISOString());
    const row = this.db
      .prepare("SELECT expires_at FROM sessions WHERE token_hash = ?")
      .get(tokenHash) as { expires_at: string } | undefined;
    return row ? { expiresAt: row.expires_at } : undefined;
  }

  touchSession(tokenHash: string, expiresAt: Date, now: Date = new Date()): void {
    this.db
      .prepare("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?")
      .run(now.toISOString(), expiresAt.toISOString(), tokenHash);
  }

  deleteSession(tokenHash: string): void {
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
  }

  deleteAllSessions(): void {
    this.db.prepare("DELETE FROM sessions").run();
  }
}
