import type { Database } from "better-sqlite3";

export type LockResult =
  { acquired: true; expiresAt: string } | { acquired: false; owner: string; expiresAt: string };

/** What the runs of a period cost, as stored. */
export interface UsageSince {
  /** Runs created in the period, whatever their outcome. */
  runs: number;
  /** Provider cost (USD) of the steps finished in the period. */
  costUsd: number;
}

/** What one scheduler call did, as stored for the dashboard. */
export interface SchedulerRunRecord {
  startedAt: string;
  finishedAt: string;
  /** `ran`, `nothing_to_do`, `limit_reached`, `locked` or `failed`. */
  status: string;
  /** The limit that stopped it (`max_runs_per_day`...), or the error code. */
  reason: string | null;
  detail: string | null;
  candidateId: string | null;
  workflowId: string | null;
  /** Outcome of the run it started (`published`, `awaiting_approval`...). */
  runStatus: string | null;
  /** Candidate counts when it collected first. */
  collected: Record<string, number> | null;
}

interface SchedulerRunRow {
  started_at: string;
  finished_at: string;
  status: string;
  reason: string | null;
  detail: string | null;
  candidate_id: string | null;
  workflow_id: string | null;
  run_status: string | null;
  collected_json: string | null;
}

/** Calls kept in `scheduler_runs`; older ones are deleted when a new one is stored. */
const KEPT_RUNS = 100;

/** A named lock with an owner and an expiry, and the usage totals the scheduler's limits need. */
export class SchedulerStore {
  constructor(private readonly db: Database) {}

  /**
   * Takes the lock unless another owner holds an unexpired one. An expired lock (its holder died)
   * is taken over. The check and the write are one transaction, so two callers never both win,
   * also from different processes.
   */
  acquireLock(name: string, owner: string, ttlMs: number, now: Date = new Date()): LockResult {
    return this.db
      .transaction((): LockResult => {
        const current = this.db
          .prepare("SELECT owner, expires_at FROM scheduler_locks WHERE name = ?")
          .get(name) as { owner: string; expires_at: string } | undefined;

        if (current && current.owner !== owner && current.expires_at > now.toISOString()) {
          return { acquired: false, owner: current.owner, expiresAt: current.expires_at };
        }

        const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
        this.db
          .prepare(
            `INSERT INTO scheduler_locks (name, owner, acquired_at, expires_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(name) DO UPDATE SET
               owner = excluded.owner, acquired_at = excluded.acquired_at, expires_at = excluded.expires_at`
          )
          .run(name, owner, now.toISOString(), expiresAt);
        return { acquired: true, expiresAt };
      })
      .immediate();
  }

  /** Releases the lock if `owner` still holds it (it may have expired and been taken over). */
  releaseLock(name: string, owner: string): void {
    this.db.prepare("DELETE FROM scheduler_locks WHERE name = ? AND owner = ?").run(name, owner);
  }

  /** Runs created and cost incurred since `since`: the steps of runs and the model calls outside them. */
  usageSince(since: Date): UsageSince {
    const cutoff = since.toISOString();
    const runs = this.db
      .prepare("SELECT COUNT(*) AS count FROM workflows WHERE created_at >= ?")
      .get(cutoff) as { count: number };
    const cost = this.db
      .prepare("SELECT SUM(cost_usd) AS cost FROM workflow_steps WHERE completed_at >= ?")
      .get(cutoff) as { cost: number | null };
    const outside = this.db
      .prepare("SELECT SUM(cost_usd) AS cost FROM model_usage WHERE created_at >= ?")
      .get(cutoff) as { cost: number | null };
    return { runs: runs.count, costUsd: (cost.cost ?? 0) + (outside.cost ?? 0) };
  }

  /**
   * Records model calls made outside a run (the editorial profile, enrichment, topic selection),
   * so the daily and monthly limits count them too.
   */
  recordModelUsage(
    kind: string,
    usage: { totalTokens: number; costUsd: number },
    now: Date = new Date()
  ): void {
    if (usage.totalTokens === 0 && usage.costUsd === 0) return;
    this.db
      .prepare(
        "INSERT INTO model_usage (kind, total_tokens, cost_usd, created_at) VALUES (?, ?, ?, ?)"
      )
      .run(kind, usage.totalTokens, usage.costUsd, now.toISOString());
  }

  /** Scheduler calls that started a run since `since` (the weekly and daily rhythm). */
  runsStartedSince(since: Date): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM scheduler_runs WHERE status = 'ran' AND started_at >= ?"
      )
      .get(since.toISOString()) as { count: number };
    return row.count;
  }

  /** Stores the outcome of a scheduler call and keeps only the latest ones. */
  recordRun(record: SchedulerRunRecord): void {
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO scheduler_runs
             (started_at, finished_at, status, reason, detail, candidate_id, workflow_id, run_status, collected_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          record.startedAt,
          record.finishedAt,
          record.status,
          record.reason,
          record.detail,
          record.candidateId,
          record.workflowId,
          record.runStatus,
          record.collected ? JSON.stringify(record.collected) : null
        );
      this.db
        .prepare(
          `DELETE FROM scheduler_runs WHERE id NOT IN
             (SELECT id FROM scheduler_runs ORDER BY id DESC LIMIT ?)`
        )
        .run(KEPT_RUNS);
    })();
  }

  /** The most recent scheduler calls, newest first. */
  recentRuns(limit = 10): SchedulerRunRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM scheduler_runs ORDER BY id DESC LIMIT ?")
      .all(limit) as SchedulerRunRow[];
    return rows.map((row) => ({
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      status: row.status,
      reason: row.reason,
      detail: row.detail,
      candidateId: row.candidate_id,
      workflowId: row.workflow_id,
      runStatus: row.run_status,
      collected: row.collected_json
        ? (JSON.parse(row.collected_json) as Record<string, number>)
        : null
    }));
  }
}
