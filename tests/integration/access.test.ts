import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildServer } from "../../apps/server/src/app";
import { runCli } from "../../apps/cli/src/run";
import { createApplication, type Application } from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";

const KEY = "access-test-key";
const NAS = "nas.local:3000";
const dashboard = { "x-openblog-request": "1" };

describe("dashboard access over HTTP (ADR-056)", () => {
  let dir: string;
  let application: Application;
  let codes: string[];
  const open: Array<{ close(): Promise<unknown> }> = [];

  const config = () => ({
    OPENBLOG_MEMORY_DB_PATH: path.join(dir, "memory.db"),
    OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
    OPENBLOG_DATA_DIR: path.join(dir, "data"),
    OPENBLOG_LOG_LEVEL: "fatal"
  });

  async function server() {
    application = await createApplication(loadEnv(config()));
    codes = [];
    const app = await buildServer({
      application,
      apiKey: KEY,
      dashboardRoot: false,
      onSetupCode: (code) => codes.push(code)
    });
    open.push(app);
    return app;
  }

  const cookieOf = (response: { headers: Record<string, unknown> }) =>
    String(response.headers["set-cookie"]).split(";")[0]!;

  async function claim(app: Awaited<ReturnType<typeof server>>, host = NAS) {
    await app.inject({ method: "GET", url: "/auth/session", headers: { host } });
    const response = await app.inject({
      method: "POST",
      url: "/setup/claim",
      headers: { host, ...dashboard },
      payload: { code: codes[0], password: "a long password" }
    });
    expect(response.statusCode).toBe(200);
    return cookieOf(response);
  }

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "openblog-access-"));
  });

  afterEach(async () => {
    await Promise.all(open.splice(0).map((app) => app.close()));
    rmSync(dir, { force: true, recursive: true });
  });

  it("serves the page and the claim to any host while unclaimed, and nothing else", async () => {
    const app = await server();
    const session = await app.inject({
      method: "GET",
      url: "/auth/session",
      headers: { host: NAS }
    });
    expect(session.statusCode).toBe(200);
    expect(session.json()).toEqual({ authenticated: false, claimed: false, setupCompleted: false });
    expect(session.headers["cache-control"]).toBe("no-store");
    // The code is reported once, for the server log.
    await app.inject({ method: "GET", url: "/auth/session", headers: { host: NAS } });
    expect(codes).toHaveLength(1);

    for (const url of ["/runs", "/topics", "/settings", "/openapi.json"]) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: { host: NAS, authorization: `Bearer ${KEY}` }
      });
      expect(response.statusCode, url).toBe(421);
    }
  });

  it("claims with the code, learns the host, and the session reaches the API", async () => {
    const app = await server();
    await app.inject({ method: "GET", url: "/auth/session", headers: { host: NAS } });

    const wrong = await app.inject({
      method: "POST",
      url: "/setup/claim",
      headers: { host: NAS, ...dashboard },
      payload: { code: "AAAA-BBBB-CCCC", password: "a long password" }
    });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).toMatchObject({ code: "invalid_code" });

    const cookie = await claim(app);
    expect(cookie).toMatch(/^openblog_session=/);
    const set = String(
      (
        await app.inject({
          method: "POST",
          url: "/auth/login",
          headers: { host: NAS, ...dashboard },
          payload: { password: "a long password" }
        })
      ).headers["set-cookie"]
    );
    expect(set).toContain("HttpOnly");
    expect(set).toContain("SameSite=Strict");

    const runs = await app.inject({ method: "GET", url: "/runs", headers: { host: NAS, cookie } });
    expect(runs.statusCode).toBe(200);
    expect(application.access!.allowedHosts()).toEqual(["nas.local"]);

    // Other hosts are refused again now that the server has an owner.
    const other = await app.inject({
      method: "GET",
      url: "/auth/session",
      headers: { host: "evil.example" }
    });
    expect(other.statusCode).toBe(421);
    const again = await app.inject({
      method: "POST",
      url: "/setup/claim",
      headers: { host: NAS, ...dashboard },
      payload: { code: codes[0], password: "another password" }
    });
    expect(again.statusCode).toBe(409);
  });

  it("refuses state changes with a session but without the dashboard header or from another origin", async () => {
    const app = await server();
    const cookie = await claim(app);
    const post = (headers: Record<string, string>) =>
      app.inject({
        method: "POST",
        url: "/runs",
        headers: { host: NAS, cookie, ...headers },
        payload: { topic: "T" }
      });
    expect((await post({})).json()).toMatchObject({ code: "csrf" });
    expect((await post({ ...dashboard, origin: "https://evil.example" })).statusCode).toBe(403);
    // A GET needs no header; the API key needs no cookie and no header.
    const read = await app.inject({ method: "GET", url: "/runs", headers: { host: NAS, cookie } });
    expect(read.statusCode).toBe(200);
    const script = await app.inject({
      method: "GET",
      url: "/runs",
      headers: { authorization: `Bearer ${KEY}` }
    });
    expect(script.statusCode).toBe(200);
    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      headers: { host: NAS },
      payload: { password: "a long password" }
    });
    expect(login.statusCode).toBe(403);
  });

  it("signs out, and rate-limits wrong passwords", async () => {
    const app = await server();
    const cookie = await claim(app);
    const out = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { host: NAS, cookie, ...dashboard }
    });
    expect(String(out.headers["set-cookie"])).toContain("Max-Age=0");
    expect(
      (await app.inject({ method: "GET", url: "/runs", headers: { host: NAS, cookie } })).statusCode
    ).toBe(401);

    const attempt = () =>
      app.inject({
        method: "POST",
        url: "/auth/login",
        headers: { host: NAS, ...dashboard },
        payload: { password: "nope nope nope" }
      });
    for (let i = 0; i < 10; i += 1) expect((await attempt()).statusCode).toBe(401);
    const limited = await attempt();
    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toBeDefined();
  });

  it("resets the password from the CLI; the server issues a new code", async () => {
    const app = await server();
    const cookie = await claim(app);
    const out: string[] = [];
    const code = await runCli({
      argv: ["password", "reset", "--json"],
      env: config(),
      stdout: (text) => out.push(text)
    });
    expect(code).toBe(0);
    expect(JSON.parse(out[0]!)).toMatchObject({ command: "password reset", status: "ok" });

    expect(
      (await app.inject({ method: "GET", url: "/runs", headers: { host: NAS, cookie } })).statusCode
    ).toBe(401);
    const session = await app.inject({
      method: "GET",
      url: "/auth/session",
      headers: { host: NAS }
    });
    expect(session.json()).toMatchObject({ claimed: false });
    expect(codes).toHaveLength(2);
  });

  it("marks the setup wizard as completed for a signed-in browser", async () => {
    const app = await server();
    const cookie = await claim(app);
    const done = await app.inject({
      method: "POST",
      url: "/setup/complete",
      headers: { host: NAS, cookie, ...dashboard }
    });
    expect(done.json()).toEqual({ claimed: true, setupCompleted: true });
  });
});
