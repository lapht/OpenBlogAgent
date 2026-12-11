import type { Database } from "better-sqlite3";

/** A run the autopilot started and still looks after (ADR-058). */
export interface AutopilotRunRecord {
  workflowId: string;
  candidateId: string | null;
  /** Automatic revisions made after the run failed the checks. */
  revisions: number;
  /** Automatic resumes made after the run failed or was interrupted. */
  resumeAttempts: number;
  /** Not resumed before this time (exponential backoff); null: as soon as possible. */
  nextRetryAt: string | null;
  createdAt: string;
}

/** An autopilot run whose stored status still needs the autopilot: `needs_review`, `failed`, `interrupted`. */
export interface PendingAutopilotRun extends AutopilotRunRecord {
  status: "needs_review" | "failed" | "interrupted";
  errorMessage: string | null;
}

interface AutopilotRunRow {
  workflow_id: string;
  candidate_id: string | null;
  revisions: number;
  resume_attempts: number;
  next_retry_at: string | null;
  created_at: string;
}

const mapRow = (row: AutopilotRunRow): AutopilotRunRecord => ({
  workflowId: row.workflow_id,
  candidateId: row.candidate_id,
  revisions: row.revisions,
  resumeAttempts: row.resume_attempts,
  nextRetryAt: row.next_retry_at,
  createdAt: row.created_at
});

/** The runs the autopilot started, with the revisions and resumes it spent on each. */
export class AutopilotStore {
  constructor(private readonly db: Database) {}

  /** Starts looking after a run; registering it again changes nothing. */
  register(workflowId: string, candidateId: string | null, now: Date = new Date()): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO autopilot_runs
           (workflow_id, candidate_id, revisions, resume_attempts, next_retry_at, created_at)
         VALUES (?, ?, 0, 0, NULL, ?)`
      )
      .run(workflowId, candidateId, now.toISOString());
  }

  get(workflowId: string): AutopilotRunRecord | null {
    const row = this.db
      .prepare("SELECT * FROM autopilot_runs WHERE workflow_id = ?")
      .get(workflowId) as AutopilotRunRow | undefined;
    return row ? mapRow(row) : null;
  }

  /** Counts one more automatic revision. */
  countRevision(workflowId: string): void {
    this.db
      .prepare("UPDATE autopilot_runs SET revisions = revisions + 1 WHERE workflow_id = ?")
      .run(workflowId);
  }

  /** Counts one more automatic resume; the run is due again only after a new failure. */
  countResume(workflowId: string): void {
    this.db
      .prepare(
        `UPDATE autopilot_runs SET resume_attempts = resume_attempts + 1, next_retry_at = NULL
         WHERE workflow_id = ?`
      )
      .run(workflowId);
  }

  /** When a failed run may be resumed next. */
  scheduleRetry(workflowId: string, at: Date): void {
    this.db
      .prepare("UPDATE autopilot_runs SET next_retry_at = ? WHERE workflow_id = ?")
      .run(at.toISOString(), workflowId);
  }

  /** Autopilot runs that still need it, oldest first. */
  pending(): PendingAutopilotRun[] {
    const rows = this.db
      .prepare(
        `SELECT a.*, w.status AS status, w.error_message AS error_message
         FROM autopilot_runs a JOIN workflows w ON w.id = a.workflow_id
         WHERE w.status IN ('needs_review', 'failed', 'interrupted')
         ORDER BY a.created_at ASC, a.rowid ASC`
      )
      .all() as Array<
      AutopilotRunRow & { status: PendingAutopilotRun["status"]; error_message: string | null }
    >;
    return rows.map((row) => ({
      ...mapRow(row),
      status: row.status,
      errorMessage: row.error_message
    }));
  }
}
