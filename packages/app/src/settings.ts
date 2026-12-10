import {
  resolveSettings,
  validateStoredSettings,
  type EffectiveSetting,
  type EnvironmentSource,
  type EnvSchema,
  type StoredSettings
} from "@openblog/config";
import {
  createSQLiteMemoryService,
  type SecretStore,
  type SettingsAuthor,
  type SettingsStore,
  type SettingsVersionRecord
} from "@openblog/storage";

import {
  createSecretsService,
  loadSecretsKey,
  type SecretStatus,
  type SecretsService
} from "./secrets";

/** A rollback to a version that was never stored. */
export class SettingsVersionNotFoundError extends Error {
  readonly code = "not_found";
  constructor(readonly version: number) {
    super(`Settings version ${version} does not exist`);
    this.name = "SettingsVersionNotFoundError";
  }
}

export interface SettingsView {
  /** The active stored version; null when nothing was stored (environment and defaults only). */
  version: number | null;
  fields: EffectiveSetting[];
}

/** Stored runtime settings with the precedence of ADR-048. */
export interface SettingsService {
  activeVersion(): number | null;
  /** Effective values with their source; credentials are reported as set or not, never shown. */
  show(): SettingsView;
  /** The effective configuration of one stored version (null: none stored) under this environment. */
  configFor(version: number | null): EnvSchema;
  /** Newest first. */
  history(limit?: number): SettingsVersionRecord[];
  /** The raw values of the active version, as `config import` reads them back. */
  exportStored(): StoredSettings;
  /**
   * Writes a new version: the active values with `changes` applied (`null` removes a key).
   * Validated first: an invalid or locked key throws `SettingsValidationError` and writes nothing.
   */
  update(
    changes: Record<string, string | null>,
    meta: { author: SettingsAuthor; note?: string }
  ): SettingsVersionRecord;
  /**
   * Writes a new version holding the settings of an earlier one (credentials are not versioned and
   * stay as they are). Same validation as `update`; a key an environment variable now locks is
   * refused only if the rollback would change it. Throws when the version does not exist.
   */
  rollback(version: number, meta: { author: SettingsAuthor; note?: string }): SettingsVersionRecord;
  /** Writes a new version holding exactly `settings` (import). Same validation as `update`. */
  replace(
    settings: Record<string, unknown>,
    meta: { author: SettingsAuthor; note?: string }
  ): SettingsVersionRecord;
  /** Credentials: status only; absent without the encrypted store. */
  secretStatus(): SecretStatus[];
  /**
   * Stores (or with `null` clears) a credential encrypted, then writes a settings version without
   * the value, so the next run builds with it (ADR-049). Returns only the status.
   */
  setSecret(
    name: string,
    value: string | null,
    meta: { author: SettingsAuthor }
  ): { status: SecretStatus; version: SettingsVersionRecord };
  /** Re-encrypts all stored credentials with a new key (written to the key file unless it is given). */
  rotateSecretsKey(newKey?: Buffer): { count: number; keyFile?: string };
}

export function createSettingsService(options: {
  store: SettingsStore;
  environment: EnvironmentSource;
  secrets?: SecretsService;
}): SettingsService {
  const { store, environment, secrets } = options;
  const secretValues = () => secrets?.values() ?? {};
  const requireSecrets = (): SecretsService => {
    if (!secrets) throw new Error("Credentials need the encrypted store");
    return secrets;
  };

  const write = (
    settings: Record<string, unknown>,
    changed: string[],
    meta: { author: SettingsAuthor; note?: string }
  ): SettingsVersionRecord => {
    const clean = validateStoredSettings(settings, { environment, changed });
    // The whole configuration must still load: catches a value valid alone but not with the rest.
    resolveSettings(environment, clean, secretValues());
    return store.create({
      settings: clean as Record<string, string>,
      author: meta.author,
      note: meta.note
    });
  };

  return {
    activeVersion: () => store.latestId(),
    show() {
      const latest = store.latest();
      return {
        version: latest?.id ?? null,
        fields: resolveSettings(environment, latest?.settings ?? {}, secretValues()).fields
      };
    },
    configFor(version) {
      if (version === null) return resolveSettings(environment, {}, secretValues()).config;
      const record = store.get(version);
      if (!record) throw new Error(`Settings version ${version} does not exist`);
      return resolveSettings(environment, record.settings, secretValues()).config;
    },
    history: (limit) => store.list(limit),
    exportStored: () => ({ ...(store.latest()?.settings ?? {}) }),
    update(changes, meta) {
      const next: Record<string, unknown> = { ...(store.latest()?.settings ?? {}) };
      for (const [key, value] of Object.entries(changes)) {
        if (value === null || value === "") delete next[key];
        else next[key] = value;
      }
      // A removed key is checked too, so an unknown or bootstrap key is reported, not ignored.
      for (const [key, value] of Object.entries(changes)) {
        if (value === null || value === "") validateStoredSettings({ [key]: "" }, {});
      }
      return write(next, Object.keys(changes), meta);
    },
    rollback(version, meta) {
      const target = store.get(version);
      if (!target) throw new SettingsVersionNotFoundError(version);
      const active = store.latest()?.settings ?? {};
      const changed = [
        ...new Set([...Object.keys(active), ...Object.keys(target.settings)])
      ].filter((key) => active[key] !== target.settings[key]);
      return write({ ...target.settings }, changed, {
        author: meta.author,
        note: meta.note ?? `rollback to version ${version}`
      });
    },
    replace(settings, meta) {
      return write(settings, Object.keys(settings), meta);
    },
    secretStatus: () => secrets?.status() ?? [],
    setSecret(name, value, meta) {
      const service = requireSecrets();
      const status = value === null ? service.clear(name) : service.set(name, value);
      // Same runtime settings, new version: the next run is built with the new credential.
      const version = store.create({
        settings: { ...(store.latest()?.settings ?? {}) },
        author: meta.author,
        note: `credential ${name} ${value === null ? "cleared" : "set"}`
      });
      return { status, version };
    },
    rotateSecretsKey: (newKey) => requireSecrets().rotateKey(newKey)
  };
}

/**
 * Opens only the settings of the database (for `openblog config`): no providers, publishers or
 * prompt files are loaded, so a broken runtime setting can still be fixed from the command line.
 */
export async function openSettings(
  config: SecretsConfig,
  environment: EnvironmentSource
): Promise<{ settings: SettingsService; close(): Promise<void> }> {
  const handle = await createSQLiteMemoryService({ filePath: config.OPENBLOG_MEMORY_DB_PATH });
  try {
    return {
      settings: createSettingsService({
        store: handle.settings,
        environment,
        secrets: openSecrets(config, handle.secrets, environment)
      }),
      close: () => handle.disconnect()
    };
  } catch (error) {
    await handle.disconnect();
    throw error;
  }
}

type SecretsConfig = Pick<
  EnvSchema,
  "OPENBLOG_MEMORY_DB_PATH" | "OPENBLOG_SECRETS_KEY" | "OPENBLOG_DATA_DIR"
>;

/** Loads the key (failing now, with an actionable message, if it cannot open the store). */
export function openSecrets(
  config: SecretsConfig,
  store: SecretStore,
  environment: EnvironmentSource
): SecretsService {
  const loaded = loadSecretsKey(config, store);
  return createSecretsService({ store, key: loaded.key, environment, keyFile: loaded.file });
}

/**
 * `openblog secrets reset`: deletes every stored credential without needing the key, for a key
 * that is lost. Writes a settings version noting it. Values set by the environment are untouched.
 */
export async function resetSecrets(
  config: Pick<EnvSchema, "OPENBLOG_MEMORY_DB_PATH">,
  meta: { author: SettingsAuthor }
): Promise<{ count: number; version: SettingsVersionRecord | null }> {
  const handle = await createSQLiteMemoryService({ filePath: config.OPENBLOG_MEMORY_DB_PATH });
  try {
    const count = handle.secrets.deleteAll();
    const version =
      count > 0
        ? handle.settings.create({
            settings: { ...(handle.settings.latest()?.settings ?? {}) },
            author: meta.author,
            note: `credentials reset (${count} deleted)`
          })
        : null;
    return { count, version };
  } finally {
    await handle.disconnect();
  }
}
