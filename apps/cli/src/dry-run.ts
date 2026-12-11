import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { EnvSchema } from "@openblog/config";

/** The stand-in publisher of `--dry-run`, shared with the wizard's trial article. */
export { createDryRunPublisher } from "@openblog/app";

export interface DryRunWorkspace {
  /** Database path for the run: a throwaway copy of the real one. */
  dbPath: string;
  cleanup(): void;
}

/**
 * A dry run must not leave a trace, but it still has to see earlier runs (duplicates, resume,
 * approve). It therefore works on a temporary copy of the database, deleted afterwards.
 */
export function prepareDryRunWorkspace(config: EnvSchema): DryRunWorkspace {
  const source =
    config.OPENBLOG_MEMORY_DB_PATH ?? path.resolve(process.cwd(), "data", "openblog-memory.db");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-dry-run-"));
  const dbPath = path.join(dir, "memory.db");

  for (const suffix of ["", "-wal", "-shm"]) {
    if (fs.existsSync(source + suffix)) {
      fs.copyFileSync(source + suffix, dbPath + suffix);
    }
  }

  return { dbPath, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
