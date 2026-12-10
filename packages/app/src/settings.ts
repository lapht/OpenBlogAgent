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
  type SettingsAuthor,
  type SettingsStore,
  type SettingsVersionRecord
} from "@openblog/storage";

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
  /** Writes a new version holding exactly `settings` (import). Same validation as `update`. */
  replace(
    settings: Record<string, unknown>,
    meta: { author: SettingsAuthor; note?: string }
  ): SettingsVersionRecord;
}

export function createSettingsService(options: {
  store: SettingsStore;
  environment: EnvironmentSource;
}): SettingsService {
  const { store, environment } = options;

  const write = (
    settings: Record<string, unknown>,
    changed: string[],
    meta: { author: SettingsAuthor; note?: string }
  ): SettingsVersionRecord => {
    const clean = validateStoredSettings(settings, { environment, changed });
    // The whole configuration must still load: catches a value valid alone but not with the rest.
    resolveSettings(environment, clean);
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
        fields: resolveSettings(environment, latest?.settings ?? {}).fields
      };
    },
    configFor(version) {
      if (version === null) return resolveSettings(environment, {}).config;
      const record = store.get(version);
      if (!record) throw new Error(`Settings version ${version} does not exist`);
      return resolveSettings(environment, record.settings).config;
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
    replace(settings, meta) {
      return write(settings, Object.keys(settings), meta);
    }
  };
}

/**
 * Opens only the settings of the database (for `openblog config`): no providers, publishers or
 * prompt files are loaded, so a broken runtime setting can still be fixed from the command line.
 */
export async function openSettings(
  config: Pick<EnvSchema, "OPENBLOG_MEMORY_DB_PATH">,
  environment: EnvironmentSource
): Promise<{ settings: SettingsService; close(): Promise<void> }> {
  const handle = await createSQLiteMemoryService({ filePath: config.OPENBLOG_MEMORY_DB_PATH });
  return {
    settings: createSettingsService({ store: handle.settings, environment }),
    close: () => handle.disconnect()
  };
}
