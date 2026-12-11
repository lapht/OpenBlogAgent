import { envSchema, SECRET_ENV_KEYS, type EnvSchema } from "./schema";

/** Every configuration key, as the environment variable that sets it. */
export type SettingKey = keyof EnvSchema;

/**
 * Settings read from the environment only and never stored (ADR-048): how the process starts,
 * where its data lives and who may call it. Changing one needs a restart.
 */
export const BOOTSTRAP_KEYS = [
  "OPENBLOG_APP_NAME",
  "OPENBLOG_ENV",
  "OPENBLOG_PORT",
  "OPENBLOG_HOST",
  "OPENBLOG_ALLOWED_HOSTS",
  "OPENBLOG_DATA_DIR",
  "OPENBLOG_LOG_LEVEL",
  "OPENBLOG_LOG_PRETTY",
  "OPENBLOG_MEMORY_DB_PATH",
  "OPENBLOG_API_KEY",
  "OPENBLOG_SECRETS_KEY",
  "OPENBLOG_CORS_ORIGINS",
  "OPENBLOG_API_CONCURRENCY",
  "OPENBLOG_API_QUEUE_SIZE",
  "OPENBLOG_RUN_STALE_AFTER_MINUTES",
  "OPENBLOG_EMBEDDINGS_MODEL_DIR"
] as const satisfies readonly SettingKey[];

/** Credentials: from the environment or the encrypted store (ADR-049), never in a settings version. */
export const CREDENTIAL_KEYS = SECRET_ENV_KEYS.filter(
  (key) => !(BOOTSTRAP_KEYS as readonly string[]).includes(key)
) as Exclude<(typeof SECRET_ENV_KEYS)[number], (typeof BOOTSTRAP_KEYS)[number]>[];

const notRuntime = new Set<string>([...BOOTSTRAP_KEYS, ...SECRET_ENV_KEYS]);

/** Settings that can be stored and changed while the server runs; each run uses one snapshot of them. */
export const RUNTIME_KEYS = (Object.keys(envSchema.shape) as SettingKey[]).filter(
  (key) => !notRuntime.has(key)
);

export type SettingKind = "bootstrap" | "runtime" | "credential";
export type SettingSource = "env" | "stored" | "default";

export const settingKind = (key: string): SettingKind | undefined => {
  if (!(key in envSchema.shape)) return undefined;
  if ((BOOTSTRAP_KEYS as readonly string[]).includes(key)) return "bootstrap";
  if ((SECRET_ENV_KEYS as readonly string[]).includes(key)) return "credential";
  return "runtime";
};

/** Stored runtime settings: the raw values, as an environment variable would hold them. */
export type StoredSettings = Partial<Record<SettingKey, string>>;

/** Values of the environment the process was given; empty strings count as unset. */
export type EnvironmentSource = Record<string, string | undefined>;

const isSet = (value: string | undefined): value is string => value !== undefined && value !== "";

export interface EffectiveSetting {
  key: SettingKey;
  kind: SettingKind;
  source: SettingSource;
  /** True when an environment variable sets it: a stored value is ignored and cannot be written. */
  locked: boolean;
  /** The parsed value; undefined for an unset optional. Credentials are never included. */
  value: unknown;
  secret: boolean;
}

export interface ResolvedSettings {
  config: EnvSchema;
  fields: EffectiveSetting[];
}

/** One message per invalid key, with Zod's reason (values are never echoed). */
export class SettingsValidationError extends Error {
  readonly code = "invalid_settings";
  constructor(readonly issues: string[]) {
    super(`Invalid settings: ${issues.join("; ")}`);
    this.name = "SettingsValidationError";
  }

  /** The issues by setting, for a form that shows each one under its field. */
  get fields(): Record<string, string> {
    const fields: Record<string, string> = {};
    for (const issue of this.issues) {
      const match = /^([A-Z][A-Z0-9_]*)(?:\.[^\s:]*)?(?:\s*\([^)]*\))?:\s*(.*)$/.exec(issue);
      if (match && !fields[match[1]!]) fields[match[1]!] = match[2]!;
    }
    return fields;
  }
}

/**
 * Applies the precedence of ADR-048 per field: an environment variable wins (and locks the
 * field), else the stored value of a runtime setting, else the schema default.
 */
export function resolveSettings(
  environment: EnvironmentSource,
  stored: StoredSettings = {},
  /** Decrypted stored credentials; only credential keys are read from it. */
  secrets: Partial<Record<string, string>> = {}
): ResolvedSettings {
  const input: Record<string, string> = {};
  const sources = new Map<SettingKey, SettingSource>();
  for (const key of Object.keys(envSchema.shape) as SettingKey[]) {
    const fromEnv = environment[key];
    const fromStore = stored[key];
    if (isSet(fromEnv)) {
      input[key] = fromEnv;
      sources.set(key, "env");
    } else if (settingKind(key) === "runtime" && isSet(fromStore)) {
      input[key] = fromStore;
      sources.set(key, "stored");
    } else if (settingKind(key) === "credential" && isSet(secrets[key])) {
      input[key] = secrets[key]!;
      sources.set(key, "stored");
    } else {
      sources.set(key, "default");
    }
  }
  const parsed = envSchema.safeParse(input);
  if (!parsed.success) {
    // Messages name the key and the rule; Zod's messages for these fields never echo a value.
    throw new SettingsValidationError(
      parsed.error.issues.map(
        (issue) =>
          `${issue.path.join(".")} (${sources.get(issue.path[0] as SettingKey)}): ${issue.message}`
      )
    );
  }
  const secretKeys = new Set<string>(SECRET_ENV_KEYS);
  return {
    config: parsed.data,
    fields: (Object.keys(envSchema.shape) as SettingKey[]).map((key) => ({
      key,
      kind: settingKind(key)!,
      source: sources.get(key)!,
      locked: sources.get(key) === "env",
      value: secretKeys.has(key) ? undefined : parsed.data[key],
      secret: secretKeys.has(key)
    }))
  };
}

/**
 * Checks a new stored version before it is written: only runtime keys, string values, not
 * locked by the environment, and valid for the schema on their own. Throws
 * `SettingsValidationError` with Zod's message for each bad key.
 */
export function validateStoredSettings(
  settings: Record<string, unknown>,
  options: {
    environment?: EnvironmentSource;
    /** Keys being written now; only these are refused when an environment variable locks them. */
    changed?: string[];
  } = {}
): StoredSettings {
  const environment = options.environment ?? {};
  const changed = new Set(options.changed ?? Object.keys(settings));
  const issues: string[] = [];
  const clean: StoredSettings = {};
  for (const [key, value] of Object.entries(settings)) {
    const kind = settingKind(key);
    if (!kind) issues.push(`${key}: unknown setting`);
    else if (kind === "bootstrap")
      issues.push(`${key}: read from the environment only (bootstrap)`);
    else if (kind === "credential") issues.push(`${key}: a credential, not a stored setting`);
    else if (typeof value !== "string") issues.push(`${key}: expected a string value`);
    else if (changed.has(key) && isSet(environment[key]))
      issues.push(`${key}: locked by an environment variable`);
    else if (value !== "") clean[key as SettingKey] = value;
  }
  if (issues.length === 0) {
    const parsed = envSchema.safeParse(clean);
    if (!parsed.success) {
      issues.push(
        ...parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      );
    }
  }
  if (issues.length > 0) throw new SettingsValidationError(issues);
  return clean;
}
