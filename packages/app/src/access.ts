import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";

import type { ServerStateStore } from "@openblog/storage";

export type AccessErrorCode =
  "invalid_code" | "already_claimed" | "not_claimed" | "invalid_password" | "weak_password";

/** A refused access step; recognized by `name` across builds (server from dist, tests from src). */
export class AccessError extends Error {
  override readonly name = "AccessError";

  constructor(
    readonly code: AccessErrorCode,
    message: string
  ) {
    super(message);
  }
}

export interface AccessStatus {
  /** A password was set with the setup code: the server has an owner. */
  claimed: boolean;
  /** The setup wizard was finished. */
  setupCompleted: boolean;
}

export interface Session {
  token: string;
  expiresAt: string;
}

/**
 * Dashboard access for people who do not know what an API key is (ADR-056): until someone proves
 * they own the container with the one-time setup code from its log and sets a password, the
 * server is "unclaimed". Then the dashboard signs in with the password and a session cookie;
 * the API key keeps working for scripts.
 */
export interface AccessService {
  status(): AccessStatus;
  /**
   * The one-time code that claims an unclaimed server, generated on first need (`fresh` then, so
   * the server prints it once). Undefined once claimed.
   */
  setupCode(): { code: string; fresh: boolean } | undefined;
  /** Sets the password with the setup code, remembers the host used, and opens a session. */
  claim(input: { code: string; password: string; host?: string }): Session;
  login(password: string): Session;
  /** True for a live session; extends it (sliding expiry). */
  verifySession(token: string | undefined): boolean;
  logout(token: string | undefined): void;
  /** Host names learned at setup (besides loopback and `OPENBLOG_ALLOWED_HOSTS`). */
  allowedHosts(): string[];
  addAllowedHost(host: string): void;
  completeSetup(): void;
  /** Forgets the password and every session: the server is unclaimed again (CLI). */
  resetPassword(): void;
}

export interface AccessServiceOptions {
  store: ServerStateStore;
  clock?: () => Date;
  /** Days a session lives without use. Default 30. */
  sessionDays?: number;
}

export const MIN_PASSWORD_LENGTH = 10;
const PASSWORD_KEY = "dashboard.password";
const HOSTS_KEY = "access.allowedHosts";
const SETUP_KEY = "setup.completedAt";
// No 0/O, 1/I/L: the code is read from a terminal and typed by hand.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, keyLength: 32 };

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT.keyLength, {
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p,
    maxmem: 64 * 1024 * 1024
  });
  return [
    "scrypt",
    SCRYPT.N,
    SCRYPT.r,
    SCRYPT.p,
    salt.toString("base64"),
    hash.toString("base64")
  ].join("$");
}

function verifyPassword(password: string, stored: string): boolean {
  const [scheme, n, r, p, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const actual = scryptSync(password, Buffer.from(salt, "base64"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: 64 * 1024 * 1024
  });
  return timingSafeEqual(actual, expected);
}

function newCode(): string {
  const groups = Array.from({ length: 3 }, () =>
    Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("")
  );
  return groups.join("-");
}

/** The code as typed: case, spaces and dashes do not matter. */
const normalizeCode = (code: string): string => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function createAccessService(options: AccessServiceOptions): AccessService {
  const { store } = options;
  const clock = options.clock ?? (() => new Date());
  const sessionMs = (options.sessionDays ?? 30) * 86_400_000;
  let code: string | undefined;

  const claimed = () => Boolean(store.get<string>(PASSWORD_KEY));

  const openSession = (): Session => {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(clock().getTime() + sessionMs);
    store.createSession(sha256(token), expiresAt, clock());
    return { token, expiresAt: expiresAt.toISOString() };
  };

  const checkPassword = (password: string): void => {
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new AccessError(
        "weak_password",
        `Choose a password of at least ${MIN_PASSWORD_LENGTH} characters`
      );
    }
  };

  const service: AccessService = {
    status: () => ({ claimed: claimed(), setupCompleted: Boolean(store.get<string>(SETUP_KEY)) }),

    setupCode() {
      if (claimed()) {
        code = undefined;
        return undefined;
      }
      if (code) return { code, fresh: false };
      code = newCode();
      return { code, fresh: true };
    },

    claim({ code: given, password, host }) {
      if (claimed()) throw new AccessError("already_claimed", "This server already has a password");
      const expected = code;
      const presented = Buffer.from(sha256(normalizeCode(given)));
      if (!expected || !timingSafeEqual(presented, Buffer.from(sha256(normalizeCode(expected))))) {
        throw new AccessError(
          "invalid_code",
          "The setup code is not valid: copy it from the container log (docker logs)"
        );
      }
      checkPassword(password);
      store.set(PASSWORD_KEY, hashPassword(password), clock());
      code = undefined;
      if (host) service.addAllowedHost(host);
      return openSession();
    },

    login(password) {
      const stored = store.get<string>(PASSWORD_KEY);
      if (!stored) throw new AccessError("not_claimed", "Set a password with the setup code first");
      if (!verifyPassword(password, stored)) {
        throw new AccessError("invalid_password", "Wrong password");
      }
      return openSession();
    },

    verifySession(token) {
      if (!token) return false;
      const hash = sha256(token);
      if (!store.findSession(hash, clock())) return false;
      store.touchSession(hash, new Date(clock().getTime() + sessionMs), clock());
      return true;
    },

    logout(token) {
      if (token) store.deleteSession(sha256(token));
    },

    allowedHosts: () => store.get<string[]>(HOSTS_KEY) ?? [],

    addAllowedHost(host) {
      const name = host.trim().toLowerCase();
      if (!name) return;
      const hosts = service.allowedHosts();
      if (!hosts.includes(name)) store.set(HOSTS_KEY, [...hosts, name], clock());
    },

    completeSetup() {
      store.set(SETUP_KEY, clock().toISOString(), clock());
    },

    resetPassword() {
      store.delete(PASSWORD_KEY);
      store.deleteAllSessions();
      code = undefined;
    }
  };
  return service;
}
