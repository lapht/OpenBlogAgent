import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { resolveDataDir, type EnvSchema } from "@openblog/config";

/** Name of the file holding the generated API key, inside the data directory. */
export const API_KEY_FILE = "api-key";

type KeyConfig = Pick<
  EnvSchema,
  "OPENBLOG_API_KEY" | "OPENBLOG_DATA_DIR" | "OPENBLOG_MEMORY_DB_PATH"
>;

export interface ResolvedApiKey {
  key: string;
  /** `env`: OPENBLOG_API_KEY; `file`: generated earlier; `generated`: created by this call. */
  source: "env" | "file" | "generated";
  /** The key file (unset for `env`). */
  path?: string;
}

export const apiKeyPath = (config: KeyConfig): string =>
  path.join(resolveDataDir(config), API_KEY_FILE);

const newKey = (): string => randomBytes(32).toString("base64url");

function writeKey(file: string, key: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // Written to a temporary file and renamed, so a reader never sees half a key.
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${key}\n`, { mode: 0o600 });
  fs.chmodSync(temporary, 0o600);
  fs.renameSync(temporary, file);
}

function readKey(file: string): string | undefined {
  try {
    const key = fs.readFileSync(file, "utf8").trim();
    return key || undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * The API key of the server: OPENBLOG_API_KEY when set (it always wins), else the key stored in
 * the data directory, else a new one generated and stored there (mode 0600) so a fresh install
 * works without editing files (ADR-047).
 */
export function resolveApiKey(config: KeyConfig): ResolvedApiKey {
  if (config.OPENBLOG_API_KEY) return { key: config.OPENBLOG_API_KEY, source: "env" };
  const file = apiKeyPath(config);
  const stored = readKey(file);
  if (stored) return { key: stored, source: "file", path: file };
  const key = newKey();
  writeKey(file, key);
  return { key, source: "generated", path: file };
}

/** Replaces the stored key with a new one. Refused when OPENBLOG_API_KEY is set: that one wins. */
export function rotateApiKey(config: KeyConfig): { key: string; path: string } {
  if (config.OPENBLOG_API_KEY) {
    throw new Error(
      "OPENBLOG_API_KEY is set and always wins over the stored key: change the variable instead"
    );
  }
  const file = apiKeyPath(config);
  const key = newKey();
  writeKey(file, key);
  return { key, path: file };
}

/**
 * Reads the key on demand and picks up a rotation (`openblog api-key rotate`) without a restart:
 * the file is read again only when its modification time changes.
 */
export function createApiKeySource(resolved: ResolvedApiKey): () => string | undefined {
  if (resolved.source === "env" || !resolved.path) return () => resolved.key;
  const file = resolved.path;
  let current = resolved.key;
  let seen = fs.statSync(file).mtimeMs;
  return () => {
    try {
      const mtime = fs.statSync(file).mtimeMs;
      if (mtime !== seen) {
        seen = mtime;
        current = readKey(file) ?? current;
      }
    } catch {
      // A key file removed while running keeps the last key rather than opening the API.
    }
    return current;
  };
}
