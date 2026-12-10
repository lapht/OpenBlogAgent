import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** AES-256-GCM with a random 96-bit IV per value, the setting name as additional data (ADR-049). */
const ALGORITHM = "aes-256-gcm";
export const SECRETS_KEY_BYTES = 32;

export interface EncryptedValue {
  iv: string;
  tag: string;
  ciphertext: string;
}

/** Thrown when a value cannot be decrypted: wrong key, tampered data or a value moved to another name. */
export class SecretsKeyError extends Error {
  readonly code = "secrets_key_invalid";
  constructor(message: string) {
    super(message);
    this.name = "SecretsKeyError";
  }
}

export const generateSecretsKey = (): Buffer => randomBytes(SECRETS_KEY_BYTES);

/** Decodes a base64 key and checks its length; never echoes the value. */
export function parseSecretsKey(encoded: string, origin: string): Buffer {
  const key = Buffer.from(encoded.trim(), "base64");
  if (key.length !== SECRETS_KEY_BYTES) {
    throw new SecretsKeyError(
      `${origin} must be ${SECRETS_KEY_BYTES} bytes encoded in base64 (e.g. \`openssl rand -base64 32\`)`
    );
  }
  return key;
}

export function encryptSecret(name: string, plaintext: string, key: Buffer): EncryptedValue {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(name, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64")
  };
}

export function decryptSecret(name: string, value: EncryptedValue, key: Buffer): string {
  try {
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(value.iv, "base64"));
    decipher.setAAD(Buffer.from(name, "utf8"));
    decipher.setAuthTag(Buffer.from(value.tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(value.ciphertext, "base64")),
      decipher.final()
    ]).toString("utf8");
  } catch {
    throw new SecretsKeyError(
      `The stored value of ${name} cannot be decrypted: the secrets key is wrong or the data was altered`
    );
  }
}
