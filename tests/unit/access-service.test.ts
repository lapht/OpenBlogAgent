import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import { AccessError, createAccessService } from "../../packages/app/src/access";
import { runStorageMigrations } from "../../packages/storage/src/database";
import { ServerStateStore } from "../../packages/storage/src/access";

function service(start = new Date("2026-12-01T10:00:00Z")) {
  const db = new Database(":memory:");
  runStorageMigrations(db);
  let now = start;
  const access = createAccessService({ store: new ServerStateStore(db), clock: () => now });
  return {
    access,
    db,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    }
  };
}

const DAY = 86_400_000;

describe("dashboard access", () => {
  it("is unclaimed until the setup code and a password are given", () => {
    const { access } = service();
    expect(access.status()).toEqual({ claimed: false, setupCompleted: false });
    const first = access.setupCode()!;
    expect(first.fresh).toBe(true);
    expect(first.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(first.code).not.toMatch(/[01OIL]/);
    expect(access.setupCode()).toEqual({ code: first.code, fresh: false });

    expect(() => access.claim({ code: "WRONG-CODE-XXXX", password: "long enough pw" })).toThrow(
      expect.objectContaining({ name: "AccessError", code: "invalid_code" })
    );
    expect(() => access.claim({ code: first.code, password: "short" })).toThrow(
      expect.objectContaining({ code: "weak_password" })
    );

    // Case, spaces and dashes do not matter when typing the code.
    const session = access.claim({
      code: ` ${first.code.toLowerCase().replace(/-/g, " ")} `,
      password: "a long password",
      host: "NAS.local"
    });
    expect(session.token.length).toBeGreaterThan(30);
    expect(access.status().claimed).toBe(true);
    expect(access.allowedHosts()).toEqual(["nas.local"]);
    expect(access.setupCode()).toBeUndefined();
    expect(() => access.claim({ code: first.code, password: "a long password" })).toThrow(
      expect.objectContaining({ code: "already_claimed" })
    );
  });

  it("stores only a scrypt hash of the password and of session tokens", () => {
    const { access, db } = service();
    const session = access.claim({ code: access.setupCode()!.code, password: "a long password" });
    const dump =
      JSON.stringify(db.prepare("SELECT * FROM server_state").all()) +
      JSON.stringify(db.prepare("SELECT * FROM sessions").all());
    expect(dump).not.toContain("a long password");
    expect(dump).not.toContain(session.token);
    expect(dump).toContain("scrypt$");
  });

  it("signs in with the password, with sliding and expiring sessions", () => {
    const { access, advance } = service();
    access.claim({ code: access.setupCode()!.code, password: "a long password" });
    expect(() => access.login("wrong password")).toThrow(AccessError);
    const { token } = access.login("a long password");
    expect(access.verifySession(token)).toBe(true);
    expect(access.verifySession("forged")).toBe(false);
    expect(access.verifySession(undefined)).toBe(false);

    advance(20 * DAY);
    expect(access.verifySession(token)).toBe(true); // used: extended by 30 days
    advance(29 * DAY);
    expect(access.verifySession(token)).toBe(true);
    advance(31 * DAY);
    expect(access.verifySession(token)).toBe(false);

    const other = access.login("a long password").token;
    access.logout(other);
    expect(access.verifySession(other)).toBe(false);
  });

  it("resets the password: every session ends and a new code is issued", () => {
    const { access } = service();
    const first = access.setupCode()!.code;
    const { token } = access.claim({ code: first, password: "a long password" });
    access.resetPassword();
    expect(access.status().claimed).toBe(false);
    expect(access.verifySession(token)).toBe(false);
    const next = access.setupCode()!;
    expect(next.fresh).toBe(true);
    expect(() => access.login("a long password")).toThrow(
      expect.objectContaining({ code: "not_claimed" })
    );
    access.claim({ code: next.code, password: "another long one" });
    expect(access.login("another long one").token).toBeTruthy();
  });

  it("records the end of the setup wizard", () => {
    const { access } = service();
    access.completeSetup();
    expect(access.status().setupCompleted).toBe(true);
  });
});
