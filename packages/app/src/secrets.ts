import fs from "node:fs";
import path from "node:path";

import {
  CREDENTIAL_KEYS,
  envSchema,
  resolveDataDir,
  SettingsValidationError,
  type EnvironmentSource,
  type EnvSchema
} from "@openblog/config";
import {
  decryptSecret,
  encryptSecret,
  generateSecretsKey,
  parseSecretsKey,
  SecretsKeyError,
  type SecretStore
} from "@openblog/storage";

/** File holding the generated secrets key, inside the data directory. */
export const SECRETS_KEY_FILE = "secret.key";

type KeyConfig = Pick<
  EnvSchema,
  "OPENBLOG_SECRETS_KEY" | "OPENBLOG_DATA_DIR" | "OPENBLOG_MEMORY_DB_PATH"
>;

export interface SecretStatus {
  name: string;
  set: boolean;
  /** Where the value in use comes from; null when unset. */
  source: "env" | "stored" | null;
  /** When the stored value was last written; null when nothing is stored. */
  updatedAt: string | null;
}

/** Write-only credentials (ADR-049): values go in, only their status comes out. */
export interface SecretsService {
  status(): SecretStatus[];
  set(name: string, value: string): SecretStatus;
  clear(name: string): SecretStatus;
  /** Decrypted values for building the configuration. Internal: never returned by an interface. */
  values(): Partial<Record<string, string>>;
  /** Re-encrypts every stored value with a new key. */
  rotateKey(newKey?: Buffer): { count: number; keyFile?: string };
}

const isSet = (value: string | undefined): boolean => value !== undefined && value !== "";

const writeKeyFile = (file: string, key: Buffer): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${key.toString("base64")}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
};

export const secretsKeyPath = (config: KeyConfig): string =>
  path.join(resolveDataDir(config), SECRETS_KEY_FILE);

/**
 * The key that encrypts stored credentials: OPENBLOG_SECRETS_KEY, else `secret.key` in the data
 * directory, generated (mode 0600) only while nothing is stored yet. A pending `secret.key.new`
 * left by an interrupted rotation is promoted when it is the one that decrypts the store.
 */
export function loadSecretsKey(
  config: KeyConfig,
  store: SecretStore
): { key: Buffer; source: "env" | "file"; file?: string } {
  if (config.OPENBLOG_SECRETS_KEY) {
    const key = parseSecretsKey(config.OPENBLOG_SECRETS_KEY, "OPENBLOG_SECRETS_KEY");
    verifyKey(store, key, "OPENBLOG_SECRETS_KEY");
    return { key, source: "env" };
  }
  const file = secretsKeyPath(config);
  const pending = `${file}.new`;
  if (fs.existsSync(file)) {
    const key = parseSecretsKey(fs.readFileSync(file, "utf8"), file);
    try {
      verifyKey(store, key, file);
    } catch (error) {
      if (!fs.existsSync(pending)) throw error;
      const next = parseSecretsKey(fs.readFileSync(pending, "utf8"), pending);
      verifyKey(store, next, pending);
      fs.renameSync(pending, file);
      return { key: next, source: "file", file };
    }
    return { key, source: "file", file };
  }
  if (store.count() > 0) {
    throw new SecretsKeyError(
      `Stored credentials exist but there is no secrets key: restore ${file} from the backup taken with the database, or set OPENBLOG_SECRETS_KEY to it. If it is lost, \`openblog secrets reset\` deletes the stored credentials so they can be set again`
    );
  }
  const key = generateSecretsKey();
  writeKeyFile(file, key);
  return { key, source: "file", file };
}

function verifyKey(store: SecretStore, key: Buffer, origin: string): void {
  for (const secret of store.list()) {
    try {
      decryptSecret(secret.name, secret, key);
    } catch {
      throw new SecretsKeyError(
        `The secrets key from ${origin} does not decrypt the stored credentials (${secret.name}): restore the key that was in use (secret.key from the backup taken with the database, or the previous OPENBLOG_SECRETS_KEY). If it is lost, \`openblog secrets reset\` deletes the stored credentials so they can be set again`
      );
    }
  }
}

export function createSecretsService(options: {
  store: SecretStore;
  key: Buffer;
  environment: EnvironmentSource;
  /** Where a rotated key is written; absent when the key comes from OPENBLOG_SECRETS_KEY. */
  keyFile?: string;
  /** Called after a value changed, so a new settings version makes the next run use it. */
  onChange?: (name: string, action: "set" | "clear") => void;
}): SecretsService {
  const { store, environment } = options;
  let key = options.key;

  const check = (name: string): void => {
    if (!(CREDENTIAL_KEYS as readonly string[]).includes(name)) {
      throw new SettingsValidationError([
        `${name}: not a credential (one of ${CREDENTIAL_KEYS.join(", ")})`
      ]);
    }
    if (isSet(environment[name])) {
      throw new SettingsValidationError([`${name}: locked by an environment variable`]);
    }
  };

  const status = (name: string): SecretStatus => {
    const stored = store.list().find((secret) => secret.name === name);
    const fromEnv = isSet(environment[name]);
    return {
      name,
      set: fromEnv || Boolean(stored),
      source: fromEnv ? "env" : stored ? "stored" : null,
      updatedAt: stored?.updatedAt ?? null
    };
  };

  return {
    status: () => CREDENTIAL_KEYS.map(status),
    set(name, value) {
      check(name);
      if (!value) throw new SettingsValidationError([`${name}: empty value (use clear)`]);
      const field = envSchema.shape[name as keyof typeof envSchema.shape];
      const parsed = field.safeParse(value);
      if (!parsed.success) {
        // The rule only, never the value.
        throw new SettingsValidationError(
          parsed.error.issues.map((issue) => `${name}: ${issue.message}`)
        );
      }
      store.put(name, encryptSecret(name, value, key));
      options.onChange?.(name, "set");
      return status(name);
    },
    clear(name) {
      check(name);
      if (store.delete(name)) options.onChange?.(name, "clear");
      return status(name);
    },
    values() {
      return Object.fromEntries(
        store.list().map((secret) => [secret.name, decryptSecret(secret.name, secret, key)])
      );
    },
    rotateKey(newKey) {
      const next = newKey ?? generateSecretsKey();
      const secrets = store.list();
      const reencrypted = secrets.map((secret) => ({
        name: secret.name,
        value: encryptSecret(secret.name, decryptSecret(secret.name, secret, key), next),
        updatedAt: secret.updatedAt
      }));
      // Key file first as `.new`, then the database, then the rename: a crash in between leaves
      // a pair that `loadSecretsKey` can still open.
      const pending = options.keyFile ? `${options.keyFile}.new` : undefined;
      if (pending) writeKeyFile(pending, next);
      store.replaceAll(reencrypted);
      if (pending && options.keyFile) fs.renameSync(pending, options.keyFile);
      key = next;
      return { count: secrets.length, keyFile: options.keyFile };
    }
  };
}
