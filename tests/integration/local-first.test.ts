import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildServer } from "../../apps/server/src/app";
import { hostName } from "../../apps/server/src/plugins/local-first";
import { runCli } from "../../apps/cli/src/run";
import {
  apiKeyPath,
  createApiKeySource,
  createApplication,
  resolveApiKey,
  rotateApiKey
} from "../../packages/app/src";
import { allowedHostNames, loadEnv, resolveDataDir } from "../../packages/config/src";

const KEY = "local-first-key";

describe("local-first server", () => {
  let dir: string;
  const open: Array<{ close(): Promise<unknown> }> = [];

  const env = (extra: Record<string, string> = {}) =>
    loadEnv({
      OPENBLOG_MEMORY_DB_PATH: path.join(dir, "data", "memory.db"),
      OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
      OPENBLOG_LOG_LEVEL: "fatal",
      ...extra
    });

  async function server(options: Parameters<typeof buildServer>[0] = {}) {
    const application = await createApplication(env());
    const app = await buildServer({ application, apiKey: KEY, ...options });
    open.push(app);
    return app;
  }

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "openblog-local-"));
  });

  afterEach(async () => {
    await Promise.all(open.splice(0).map((app) => app.close()));
    rmSync(dir, { force: true, recursive: true });
  });

  describe("configuration", () => {
    it("listens on loopback unless told otherwise", () => {
      expect(env().OPENBLOG_HOST).toBe("127.0.0.1");
      expect(env({ OPENBLOG_HOST: "0.0.0.0" }).OPENBLOG_HOST).toBe("0.0.0.0");
    });

    it("allows loopback names plus OPENBLOG_ALLOWED_HOSTS", () => {
      expect(allowedHostNames(env())).toEqual(["localhost", "127.0.0.1", "::1"]);
      expect(
        allowedHostNames(env({ OPENBLOG_ALLOWED_HOSTS: " Blog.LAN , [fd00::1],192.168.1.5" }))
      ).toEqual(["localhost", "127.0.0.1", "::1", "blog.lan", "fd00::1", "192.168.1.5"]);
    });

    it("keeps data files beside the database unless OPENBLOG_DATA_DIR is set", () => {
      expect(resolveDataDir(env())).toBe(path.join(dir, "data"));
      expect(resolveDataDir(env({ OPENBLOG_DATA_DIR: path.join(dir, "x") }))).toBe(
        path.join(dir, "x")
      );
    });

    it("parses Host headers", () => {
      expect(hostName("localhost:3000")).toBe("localhost");
      expect(hostName("[::1]:3000")).toBe("::1");
      expect(hostName("EXAMPLE.com")).toBe("example.com");
      expect(hostName("evil.com@localhost")).toBeUndefined();
      expect(hostName("")).toBeUndefined();
      expect(hostName(undefined)).toBeUndefined();
    });
  });

  describe("Host allowlist", () => {
    it("rejects a foreign Host even with a valid key, on every route", async () => {
      const app = await server();
      for (const url of ["/runs", "/health", "/version", "/topics"]) {
        const response = await app.inject({
          method: "GET",
          url,
          headers: { host: "attacker.example:3000", authorization: `Bearer ${KEY}` }
        });
        expect(response.statusCode).toBe(421);
        expect(response.json()).toMatchObject({ code: "host_not_allowed" });
      }
    });

    it("answers loopback names and configured hosts", async () => {
      const app = await server({ allowedHosts: ["blog.lan"] });
      for (const host of ["localhost:3000", "127.0.0.1:3000", "[::1]:3000", "blog.lan:3000"]) {
        const response = await app.inject({
          method: "GET",
          url: "/runs",
          headers: { host, authorization: `Bearer ${KEY}` }
        });
        expect(response.statusCode, host).toBe(200);
      }
    });
  });

  describe("API key", () => {
    it("guards every state-changing endpoint", async () => {
      const app = await server();
      const spec = (await app.inject({ method: "GET", url: "/openapi.json" })).json() as {
        paths: Record<string, Record<string, unknown>>;
      };
      const writes = Object.entries(spec.paths).flatMap(([route, methods]) =>
        Object.keys(methods)
          .filter((method) => !["get", "head", "options"].includes(method))
          .map((method) => ({ method, url: route.replace(/\{[^}]+\}/g, "x") }))
      );
      expect(writes.length).toBeGreaterThan(5);
      for (const { method, url } of writes) {
        for (const headers of [{}, { authorization: "Bearer wrong" }, { cookie: `key=${KEY}` }]) {
          const response = await app.inject({
            method: method.toUpperCase() as "POST",
            url,
            headers,
            payload: {}
          });
          expect(response.statusCode, `${method} ${url}`).toBe(401);
        }
      }
    });

    it("generates a key on first start, stores it 0600 and reuses it", () => {
      const config = env();
      const first = resolveApiKey(config);
      expect(first.source).toBe("generated");
      expect(first.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(first.path).toBe(apiKeyPath(config));
      expect(statSync(first.path!).mode & 0o777).toBe(0o600);

      const again = resolveApiKey(config);
      expect(again).toEqual({ key: first.key, source: "file", path: first.path });
    });

    it("lets OPENBLOG_API_KEY win over the stored key", () => {
      resolveApiKey(env());
      expect(resolveApiKey(env({ OPENBLOG_API_KEY: "from-env" }))).toEqual({
        key: "from-env",
        source: "env"
      });
      expect(() => rotateApiKey(env({ OPENBLOG_API_KEY: "from-env" }))).toThrow(/OPENBLOG_API_KEY/);
    });

    it("picks up a rotated key without a restart", async () => {
      const config = env();
      const resolved = resolveApiKey(config);
      const app = await server({ apiKey: createApiKeySource(resolved) });
      const call = (key: string) =>
        app.inject({ method: "GET", url: "/runs", headers: { "x-api-key": key } });

      expect((await call(resolved.key)).statusCode).toBe(200);
      // A different mtime, as a later rotation would have.
      const rotated = rotateApiKey(config);
      const later = new Date(Date.now() + 5000);
      utimesSync(rotated.path, later, later);

      expect((await call(resolved.key)).statusCode).toBe(401);
      expect((await call(rotated.key)).statusCode).toBe(200);
    });

    it("rotates the key from the CLI", async () => {
      const config = { OPENBLOG_MEMORY_DB_PATH: path.join(dir, "data", "memory.db") };
      resolveApiKey(env());
      const before = readFileSync(apiKeyPath(env()), "utf8").trim();
      const out: string[] = [];
      const code = await runCli({
        argv: ["api-key", "rotate", "--json"],
        env: config,
        stdout: (text) => out.push(text)
      });
      expect(code).toBe(0);
      const summary = JSON.parse(out[0]!) as { apiKey: string; path: string };
      expect(summary.apiKey).not.toBe(before);
      expect(readFileSync(summary.path, "utf8").trim()).toBe(summary.apiKey);

      const refused = await runCli({
        argv: ["api-key", "rotate"],
        env: { ...config, OPENBLOG_API_KEY: "x" },
        stdout: () => undefined
      });
      expect(refused).toBe(1);
    });
  });

  describe("first run", () => {
    it("shows a generated key once, and only to a loopback client", async () => {
      const app = await server({ firstRunApiKey: "generated-key" });

      const remote = await app.inject({
        method: "GET",
        url: "/setup/api-key",
        remoteAddress: "192.168.1.50"
      });
      expect(remote.statusCode).toBe(404);

      const local = await app.inject({ method: "GET", url: "/setup/api-key" });
      expect(local.statusCode).toBe(200);
      expect(local.json()).toEqual({ apiKey: "generated-key", shownOnce: true });
      expect(local.headers["cache-control"]).toBe("no-store");

      expect((await app.inject({ method: "GET", url: "/setup/api-key" })).statusCode).toBe(404);
    });

    it("never shows a key that was not generated at this start", async () => {
      const app = await server();
      expect((await app.inject({ method: "GET", url: "/setup/api-key" })).statusCode).toBe(404);
    });
  });

  it("sends security headers and no CORS headers by default", async () => {
    const app = await server();
    const response = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://attacker.example" }
    });
    expect(response.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(response.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(response.headers["x-frame-options"]).toBe("DENY");
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
