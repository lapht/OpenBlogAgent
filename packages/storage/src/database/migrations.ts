import type { Database } from "better-sqlite3";

type Migration = (db: Database) => void;

/**
 * Ordered schema migrations; the schema version is `PRAGMA user_version` (index + 1).
 * Never edit a released migration: append a new one.
 */
const migrations: Migration[] = [
  // v1: the original schema. Idempotent so databases created before versioning (user_version 0)
  // adopt it without losing data.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS workflows (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        topic TEXT NOT NULL,
        topic_normalized TEXT NOT NULL,
        status TEXT NOT NULL,
        is_duplicate INTEGER NOT NULL DEFAULT 0,
        duplicate_of_workflow_id TEXT,
        metadata_json TEXT,
        error_message TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_workflows_topic_normalized
      ON workflows(topic_normalized);

      CREATE TABLE IF NOT EXISTS topics (
        id TEXT PRIMARY KEY,
        normalized_topic TEXT NOT NULL UNIQUE,
        first_topic TEXT NOT NULL,
        first_workflow_id TEXT NOT NULL,
        hit_count INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS prompts (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        prompt_type TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_prompts_workflow_id
      ON prompts(workflow_id);

      CREATE TABLE IF NOT EXISTS articles (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL UNIQUE,
        topic TEXT NOT NULL,
        title TEXT,
        slug TEXT,
        category TEXT,
        tags_json TEXT NOT NULL,
        article_markdown TEXT NOT NULL,
        edited_markdown TEXT NOT NULL,
        seo_json TEXT NOT NULL,
        publish_result_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
      );
    `);

    addMissingColumns(db, "workflows", { error_code: "TEXT", failed_step: "TEXT" });
  },

  // v2: per-step artifacts and publish metadata.
  (db) => {
    db.exec(`
      CREATE TABLE workflow_steps (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        step TEXT NOT NULL,
        status TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        output_json TEXT,
        error_code TEXT,
        error_message TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT NOT NULL,
        FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE,
        UNIQUE (workflow_id, step, attempt)
      );

      CREATE INDEX idx_workflow_steps_workflow_id
      ON workflow_steps(workflow_id);
    `);

    addMissingColumns(db, "articles", {
      publish_remote_id: "TEXT",
      publish_remote_url: "TEXT",
      publish_remote_status: "TEXT"
    });
  },

  // v3: review state and approval audit trail.
  (db) => {
    addMissingColumns(db, "articles", {
      review_state: "TEXT NOT NULL DEFAULT 'needs_review'",
      gate_passed: "INTEGER",
      approved_by: "TEXT",
      approved_at: "TEXT",
      approval_override_reason: "TEXT"
    });

    // Articles stored before the gate: published ones are published, nothing else is known.
    db.exec(`
      UPDATE articles
      SET review_state = 'published', gate_passed = 1
      WHERE workflow_id IN (SELECT id FROM workflows WHERE status = 'published');
    `);
  },

  // v4: provider usage per step execution.
  (db) => {
    addMissingColumns(db, "workflow_steps", {
      llm_calls: "INTEGER",
      prompt_tokens: "INTEGER",
      completion_tokens: "INTEGER",
      total_tokens: "INTEGER",
      cost_usd: "REAL"
    });
  },

  // v5: model reported by the provider per step execution.
  (db) => {
    addMissingColumns(db, "workflow_steps", { model: "TEXT" });
  },

  // v6: human decisions on stored articles (reject, revise).
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS workflow_decisions (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        action TEXT NOT NULL,
        actor TEXT NOT NULL,
        note TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_workflow_decisions_workflow_id
      ON workflow_decisions(workflow_id);
    `);
  },

  // v7: hash of the prompt each step execution sent first.
  (db) => {
    addMissingColumns(db, "workflow_steps", { prompt_hash: "TEXT" });
  },

  // v8: the backlog of topic candidates collected from research sources.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS topic_candidates (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        title_normalized TEXT NOT NULL UNIQUE,
        url TEXT NOT NULL,
        url_key TEXT NOT NULL UNIQUE,
        source TEXT NOT NULL,
        summary TEXT,
        published_at TEXT,
        collected_at TEXT NOT NULL,
        score INTEGER NOT NULL,
        score_breakdown_json TEXT NOT NULL,
        motivation TEXT NOT NULL,
        status TEXT NOT NULL,
        brief_json TEXT,
        decided_by TEXT,
        decision_note TEXT,
        decided_at TEXT,
        workflow_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_topic_candidates_status_score
      ON topic_candidates(status, score DESC);
    `);
  },

  // v9: named locks with an owner and an expiry, for the scheduler.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS scheduler_locks (
        name TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        acquired_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
    `);
  },

  // v10: the angle the model proposed for a topic candidate.
  (db) => {
    addMissingColumns(db, "topic_candidates", { enrichment_json: "TEXT" });
  },

  // v11: versioned runtime settings (ADR-048) and the version each run started with.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS settings_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        settings_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        author TEXT NOT NULL,
        note TEXT
      );
    `);
    addMissingColumns(db, "workflows", { settings_version: "INTEGER" });
  },

  // v12: credentials encrypted with AES-256-GCM (ADR-049); never plaintext.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS secrets (
        name TEXT PRIMARY KEY,
        iv TEXT NOT NULL,
        tag TEXT NOT NULL,
        ciphertext TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  },

  // v13: the outcome of each scheduler call, so the dashboard can show the last one.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS scheduler_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        status TEXT NOT NULL,
        reason TEXT,
        detail TEXT,
        candidate_id TEXT,
        workflow_id TEXT,
        run_status TEXT,
        collected_json TEXT
      );
    `);
  },

  // v14: embeddings for semantic duplicate detection (ADR-054), one per text, kind and model.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS embeddings (
        kind TEXT NOT NULL,
        ref_id TEXT NOT NULL,
        model TEXT NOT NULL,
        dimension INTEGER NOT NULL,
        vector BLOB NOT NULL,
        text_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (kind, ref_id, model)
      );
    `);
  },

  // v15: dashboard access (ADR-056): small server state (password hash, learned hosts, setup
  // progress) and login sessions, stored by the SHA-256 of their token.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS server_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
    `);
  },

  // v16: the runs the autopilot started, with the revisions and resumes it spent (ADR-058).
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS autopilot_runs (
        workflow_id TEXT PRIMARY KEY,
        candidate_id TEXT,
        revisions INTEGER NOT NULL DEFAULT 0,
        resume_attempts INTEGER NOT NULL DEFAULT 0,
        next_retry_at TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
      );
    `);
  },

  // v17: the editorial profile built from the blog's subjects (ADR-060), one row per version, and
  // the model calls made outside runs (profile, enrichment), so the monthly cap counts them.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS editorial_profiles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        profile_json TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        model TEXT,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS model_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
    `);
  },

  // v18: sources the agent found and keeps by itself (ADR-061), and the subject of each candidate.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS managed_sources (
        url TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        site TEXT NOT NULL,
        subject TEXT,
        origin TEXT NOT NULL,
        status TEXT NOT NULL,
        failures INTEGER NOT NULL DEFAULT 0,
        off_topic INTEGER NOT NULL DEFAULT 0,
        entries INTEGER NOT NULL DEFAULT 0,
        reason TEXT,
        last_checked_at TEXT,
        last_ok_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    addMissingColumns(db, "topic_candidates", { subject: "TEXT" });
  },

  // v19: the model's editorial judgment of a candidate, kept with it (ADR-062).
  (db) => {
    addMissingColumns(db, "topic_candidates", { judgment_json: "TEXT" });
  },

  // v20: the live posts of the blog, read from the publisher, for internal links (ADR-065).
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS site_posts (
        publisher_id TEXT NOT NULL,
        post_id TEXT NOT NULL,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        slug TEXT,
        excerpt TEXT,
        published_at TEXT,
        synced_at TEXT NOT NULL,
        PRIMARY KEY (publisher_id, post_id)
      );
      CREATE TABLE IF NOT EXISTS site_syncs (
        publisher_id TEXT PRIMARY KEY,
        synced_at TEXT NOT NULL,
        posts INTEGER NOT NULL,
        error TEXT
      );
    `);
  },

  // v21: the publishing calendar, the ready articles and the slots they take (ADR-067).
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS calendar_entries (
        workflow_id TEXT PRIMARY KEY,
        candidate_id TEXT,
        title TEXT,
        news INTEGER NOT NULL DEFAULT 0,
        news_date TEXT,
        ready_at TEXT NOT NULL,
        slot_at TEXT,
        status TEXT NOT NULL,
        link TEXT,
        detail TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS calendar_entries_status ON calendar_entries (status, slot_at);
    `);
  },

  // v22: statistics, as daily counts only: tracker views and Search Console rows (ADR-068).
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS page_views (
        workflow_id TEXT NOT NULL,
        day TEXT NOT NULL,
        referrer TEXT NOT NULL,
        views INTEGER NOT NULL,
        PRIMARY KEY (workflow_id, day, referrer)
      );
      CREATE TABLE IF NOT EXISTS search_stats (
        day TEXT NOT NULL,
        page TEXT NOT NULL,
        query TEXT NOT NULL,
        clicks INTEGER NOT NULL,
        impressions INTEGER NOT NULL,
        position REAL NOT NULL,
        PRIMARY KEY (day, page, query)
      );
    `);
  }
];

export const LATEST_SCHEMA_VERSION = migrations.length;

function addMissingColumns(db: Database, table: string, columns: Record<string, string>): void {
  const existing = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
    (column) => column.name
  );
  for (const [name, type] of Object.entries(columns)) {
    if (!existing.includes(name)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
  }
}

function schemaVersion(db: Database): number {
  return db.pragma("user_version", { simple: true }) as number;
}

/**
 * Brings the database to the latest schema. Each pending migration and its version bump commit
 * together, and the version is re-read under a write lock so concurrent openers apply it once.
 */
export function runStorageMigrations(db: Database): void {
  if (schemaVersion(db) >= LATEST_SCHEMA_VERSION) {
    return;
  }

  db.transaction(() => {
    for (let version = schemaVersion(db); version < LATEST_SCHEMA_VERSION; version += 1) {
      migrations[version](db);
      db.pragma(`user_version = ${version + 1}`);
    }
  }).immediate();
}
