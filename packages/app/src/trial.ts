import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { IPublisher, PublishResult } from "@openblog/publishers";

/** A publisher that accepts everything and writes nothing (dry runs, trial articles). */
export function createDryRunPublisher(id: string): IPublisher {
  return {
    id,
    name: "Dry run",
    validate: async () => ({ valid: true, issues: [] }),
    supports: () => true,
    publish: async (): Promise<PublishResult> => ({
      success: true,
      publisherId: id,
      publisherName: "Dry run",
      metadata: { dryRun: true }
    })
  };
}

/** What a trial article produced, for the wizard's last step (ADR-057). */
export interface TrialResult {
  /** The run's outcome on the throwaway copy: `awaiting_approval` when everything passed. */
  status: string;
  topic: string;
  title: string | null;
  markdown: string | null;
  metaDescription: string | null;
  category: string | null;
  tags: string[];
  violations: Array<{ code: string; severity: string; message: string }>;
  totalTokens: number;
  costUsd: number;
  durationMs: number;
  error?: { code: string; message: string };
}

/** A temporary directory for a trial, removed afterwards. */
export function trialWorkspace(): { dir: string; dbPath: string; cleanup(): void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-trial-"));
  return {
    dir,
    dbPath: path.join(dir, "memory.db"),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  };
}
