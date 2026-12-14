import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { InjectOptions } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildServer } from "../../apps/server/src/app";
import { createApplication } from "../../packages/app/src";
import { envSchema, loadEnv, RUNTIME_KEYS, settingsCatalog } from "../../packages/config/src";
import type { ContentFetcher } from "../../packages/research/src";

const KEY = "settings-key";
const auth = { authorization: `Bearer ${KEY}` };
const fixtures = path.join(__dirname, "../fixtures/research");

describe("settings API (configuration view)", () => {
  let dir: string;
  const servers: Array<{ close(): Promise<unknown> }> = [];

  const baseEnv = (extra: Record<string, string> = {}) => ({
    OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
    OPENBLOG_MEMORY_DB_PATH: path.join(dir, "memory.db"),
    OPENBLOG_LOG_LEVEL: "fatal",
    ...extra
  });

  const fetcher: ContentFetcher = {
    async fetch({ url }) {
      if (url === "https://feeds.example/rss.xml") {
        const body = readFileSync(path.join(fixtures, "rss.xml"), "utf8");
        return {
          url,
          finalUrl: url,
          status: 200,
          contentType: "application/xml",
          size: body.length,
          body
        };
      }
      throw Object.assign(new Error(`Server answered 404 for ${url}`), {
        code: "fetch_http_error"
      });
    }
  };

  async function server(extra: Record<string, string> = {}) {
    const environment = baseEnv(extra);
    const application = await createApplication(loadEnv(environment), { environment, fetcher });
    const app = await buildServer({ application, apiKey: KEY, dashboardRoot: false });
    servers.push(app);
    return app;
  }

  const call = (
    app: Awaited<ReturnType<typeof server>>,
    method: "GET" | "PUT" | "POST" | "DELETE",
    url: string,
    payload?: Record<string, unknown>
  ) => app.inject({ method, url, headers: auth, payload } as InjectOptions);

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "openblog-settings-api-"));
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    for (const app of servers.splice(0)) await app.close();
    rmSync(dir, { force: true, recursive: true });
  });

  it("describes every setting in groups, with source, lock, type and options", async () => {
    const app = await server({ OPENBLOG_PUBLICATION_POLICY: "publish_after_approval" });
    await call(app, "PUT", "/settings", { changes: { OPENBLOG_QUALITY_MIN_WORDS: "500" } });
    await call(app, "PUT", "/settings/secrets/OPENROUTER_API_KEY", { value: "sk-never-shown" });

    const response = await call(app, "GET", "/settings");
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain("sk-never-shown");
    const body = response.json() as {
      version: number;
      groups: Array<{ id: string }>;
      fields: Array<Record<string, unknown>>;
    };
    expect(body.groups.map((group) => group.id)).toEqual([
      "providers",
      "publishing",
      "quality",
      "budgets",
      "taxonomy",
      "language",
      "research",
      "schedule",
      "notifications",
      "images",
      "statistics",
      "prompts",
      "server"
    ]);
    expect(body.fields).toHaveLength(settingsCatalog().length);
    const field = (key: string) => body.fields.find((entry) => entry.key === key)!;

    expect(field("OPENBLOG_PUBLICATION_POLICY")).toMatchObject({
      group: "publishing",
      kind: "runtime",
      type: "enum",
      options: ["draft", "publish_after_approval", "publish_if_gate_passes"],
      source: "env",
      locked: true,
      value: "publish_after_approval"
    });
    expect(field("OPENBLOG_QUALITY_MIN_WORDS")).toMatchObject({
      type: "number",
      source: "stored",
      locked: false,
      value: "500",
      stored: "500",
      default: "1000"
    });
    expect(field("OPENBLOG_PROVIDERS")).toMatchObject({
      type: "list",
      options: ["openrouter", "openai-compatible", "ollama"],
      value: "openrouter,ollama",
      source: "default"
    });
    expect(field("OPENBLOG_REVIEW_ENABLED")).toMatchObject({ type: "boolean", value: "false" });
    expect(field("OPENROUTER_API_KEY")).toMatchObject({
      kind: "credential",
      secret: true,
      set: true,
      value: null,
      source: "stored"
    });
    expect(field("OPENBLOG_GHOST_ADMIN_API_KEY")).toMatchObject({ set: false, value: null });
    expect(field("OPENBLOG_PORT")).toMatchObject({ kind: "bootstrap", group: "server" });
    expect(typeof field("OPENBLOG_QUALITY_MIN_H2").description).toBe("string");
  });

  it("writes a new version per change, and refuses invalid ones per field without writing", async () => {
    const app = await server({ OPENBLOG_CONTENT_LANGUAGE: "it" });

    const saved = await call(app, "PUT", "/settings", {
      changes: { OPENBLOG_QUALITY_MIN_WORDS: "600", OPENBLOG_REVIEW_ENABLED: "true" },
      note: "shorter articles"
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({
      id: 1,
      author: "dashboard",
      note: "shorter articles",
      settings: { OPENBLOG_QUALITY_MIN_WORDS: "600", OPENBLOG_REVIEW_ENABLED: "true" }
    });

    const refused = await call(app, "PUT", "/settings", {
      changes: {
        OPENBLOG_QUALITY_MIN_WORDS: "-3",
        OPENBLOG_CONTENT_LANGUAGE: "en",
        OPENBLOG_PORT: "9",
        OPENROUTER_API_KEY: "sk-x",
        OPENBLOG_NOT_A_SETTING: "1"
      }
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.body).not.toContain("sk-x");
    expect(refused.json()).toMatchObject({
      code: "invalid_settings",
      fields: {
        OPENBLOG_CONTENT_LANGUAGE: expect.stringContaining("locked"),
        OPENBLOG_PORT: expect.stringContaining("bootstrap"),
        OPENROUTER_API_KEY: expect.stringContaining("credential"),
        OPENBLOG_NOT_A_SETTING: expect.stringContaining("unknown")
      }
    });
    const invalidValue = await call(app, "PUT", "/settings", {
      changes: { OPENBLOG_QUALITY_MIN_WORDS: "-3" }
    });
    expect(invalidValue.json().fields).toEqual({ OPENBLOG_QUALITY_MIN_WORDS: expect.any(String) });

    // A removal goes back to the default.
    const removed = await call(app, "PUT", "/settings", {
      changes: { OPENBLOG_REVIEW_ENABLED: null }
    });
    expect(removed.json().settings).toEqual({ OPENBLOG_QUALITY_MIN_WORDS: "600" });

    const history = (await call(app, "GET", "/settings/history")).json();
    expect(history.active).toBe(2);
    expect(history.versions.map((version: { id: number }) => version.id)).toEqual([2, 1]);
  });

  it("rolls back to an earlier version as a new one, leaving credentials alone", async () => {
    const app = await server();
    await call(app, "PUT", "/settings", { changes: { OPENBLOG_QUALITY_MIN_WORDS: "600" } });
    await call(app, "PUT", "/settings", {
      changes: { OPENBLOG_QUALITY_MIN_WORDS: "900", OPENBLOG_TAXONOMY_MAX_TAGS: "3" }
    });
    await call(app, "PUT", "/settings/secrets/OPENROUTER_API_KEY", { value: "sk-after" });

    const rolled = await call(app, "POST", "/settings/rollback/1");
    expect(rolled.statusCode).toBe(200);
    expect(rolled.json()).toMatchObject({
      id: 4,
      note: "rollback to version 1",
      settings: { OPENBLOG_QUALITY_MIN_WORDS: "600" }
    });
    expect(rolled.json().settings).not.toHaveProperty("OPENBLOG_TAXONOMY_MAX_TAGS");

    const fields = (await call(app, "GET", "/settings")).json().fields as Array<{
      key: string;
      value: string | null;
      set: boolean;
    }>;
    expect(fields.find((field) => field.key === "OPENBLOG_QUALITY_MIN_WORDS")?.value).toBe("600");
    expect(fields.find((field) => field.key === "OPENROUTER_API_KEY")?.set).toBe(true);

    expect((await call(app, "POST", "/settings/rollback/99")).statusCode).toBe(404);
  });

  it("refuses a rollback that would change a setting the environment now locks", async () => {
    const first = await server();
    await call(first, "PUT", "/settings", { changes: { OPENBLOG_TAXONOMY_MAX_TAGS: "2" } });
    await call(first, "PUT", "/settings", { changes: { OPENBLOG_TAXONOMY_MAX_TAGS: "4" } });
    await first.close();
    servers.splice(0);

    const locked = await server({ OPENBLOG_TAXONOMY_MAX_TAGS: "8" });
    const refused = await call(locked, "POST", "/settings/rollback/1");
    expect(refused.statusCode).toBe(400);
    expect(refused.json().fields).toHaveProperty("OPENBLOG_TAXONOMY_MAX_TAGS");
  });

  it("needs the API key", async () => {
    const app = await server();
    for (const [method, url] of [
      ["GET", "/settings"],
      ["PUT", "/settings"],
      ["GET", "/settings/history"],
      ["POST", "/settings/rollback/1"],
      ["POST", "/settings/test/provider/ollama"]
    ] as const) {
      expect((await app.inject({ method, url })).statusCode).toBe(401);
    }
  });

  describe("connection tests", () => {
    const requests: Array<{ url: string; method: string; body?: string }> = [];
    const stubFetch = (respond: (url: string, init: RequestInit) => Response) => {
      requests.splice(0);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL, init: RequestInit = {}) => {
          const url = String(input);
          requests.push({
            url,
            method: init.method ?? "GET",
            body: init.body as string | undefined
          });
          return respond(url, init);
        })
      );
    };
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" }
      });

    it("tests a provider with one tiny prompt and reports model and latency", async () => {
      const app = await server({
        OPENBLOG_PROVIDERS: "openai-compatible,ollama",
        OPENAI_COMPATIBLE_BASE_URL: "http://127.0.0.1:1234/v1",
        OPENAI_COMPATIBLE_MODEL: "local-model"
      });
      stubFetch(() => json({ model: "local-model-q4", choices: [{ message: { content: "OK" } }] }));

      const ok = await call(app, "POST", "/settings/test/provider/openai-compatible");
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({
        ok: true,
        target: "openai-compatible",
        model: "local-model-q4",
        latencyMs: expect.any(Number)
      });
      expect(JSON.parse(requests[0]!.body!)).toMatchObject({ max_tokens: 5 });

      stubFetch(() => json({ error: "bad key" }, 401));
      const refused = await call(app, "POST", "/settings/test/provider/openai-compatible");
      expect(refused.json()).toMatchObject({ ok: false, code: "auth" });

      const missing = await call(app, "POST", "/settings/test/provider/openrouter");
      expect([missing.statusCode, missing.json().code]).toEqual([400, "not_configured"]);
      expect((await call(app, "POST", "/settings/test/provider/gpt")).statusCode).toBe(404);
    });

    it("tests WordPress and Ghost with read-only requests only", async () => {
      const app = await server({
        OPENBLOG_WORDPRESS_ENDPOINT: "https://blog.example/wp-json/wp/v2",
        OPENBLOG_WORDPRESS_USERNAME: "ana",
        OPENBLOG_WORDPRESS_APPLICATION_PASSWORD: "app pass",
        OPENBLOG_GHOST_ENDPOINT: "https://ghost.example",
        OPENBLOG_GHOST_ADMIN_API_KEY: `abc123:${"a1".repeat(32)}`
      });
      stubFetch((url) =>
        url.includes("/users/me")
          ? json({ name: "Ana" })
          : url.includes("ghost")
            ? json({ posts: [] })
            : json([])
      );

      const wordpress = await call(app, "POST", "/settings/test/publisher/wordpress");
      expect(wordpress.json()).toMatchObject({ ok: true, detail: expect.stringContaining("Ana") });
      const ghost = await call(app, "POST", "/settings/test/publisher/ghost");
      expect(ghost.json()).toMatchObject({ ok: true });
      // Nothing was created or changed on either site.
      expect(requests.length).toBeGreaterThan(0);
      expect(requests.every((request) => request.method === "GET")).toBe(true);

      stubFetch(() => json({ code: "rest_forbidden" }, 401));
      const refused = await call(app, "POST", "/settings/test/publisher/wordpress");
      expect(refused.json()).toMatchObject({ ok: false, code: "auth_failed" });
    });

    it("tests the Markdown output directory without leaving a file", async () => {
      const app = await server();
      const response = await call(app, "POST", "/settings/test/publisher/markdown");
      expect(response.json()).toMatchObject({
        ok: true,
        detail: expect.stringContaining("Writable")
      });
      expect(readdirSync(path.join(dir, "out"))).toEqual([]);
      const missing = await call(app, "POST", "/settings/test/publisher/wordpress");
      expect([missing.statusCode, missing.json().code]).toEqual([400, "not_configured"]);
    });

    it("tests a research source through the fetcher, storing nothing", async () => {
      const app = await server();
      const ok = await call(app, "POST", "/settings/test/source", {
        type: "feed",
        url: "https://feeds.example/rss.xml"
      });
      expect(ok.json()).toMatchObject({
        ok: true,
        samples: expect.arrayContaining([expect.any(String)]),
        sources: [{ status: "ok", count: expect.any(Number) }]
      });
      const failed = await call(app, "POST", "/settings/test/source", {
        type: "feed",
        url: "https://feeds.example/missing.xml"
      });
      expect(failed.json()).toMatchObject({ ok: false, code: "fetch_http_error" });
      expect((await call(app, "GET", "/topics")).json().candidates).toEqual([]);
      const none = await call(app, "POST", "/settings/test/source");
      expect(none.json().code).toBe("not_configured");
    });

    it("sends one test message to the webhook", async () => {
      const app = await server({
        OPENBLOG_NOTIFY_WEBHOOK_URL: "https://hooks.example/T0/secret-token",
        OPENBLOG_NOTIFY_FORMAT: "slack"
      });
      stubFetch(() => new Response("ok"));
      const response = await call(app, "POST", "/settings/test/notification");
      expect(response.json()).toMatchObject({
        ok: true,
        detail: expect.stringContaining("hooks.example")
      });
      expect(response.body).not.toContain("secret-token");
      expect(JSON.parse(requests[0]!.body!)).toEqual({ text: expect.stringContaining("test") });

      stubFetch(() => new Response("nope", { status: 404 }));
      const failed = await call(app, "POST", "/settings/test/notification");
      expect(failed.json()).toMatchObject({ ok: false });
      expect(failed.body).not.toContain("secret-token");
    });
  });

  it("puts every setting in exactly one group of the catalog", () => {
    const keys = settingsCatalog().map((descriptor) => descriptor.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual(Object.keys(envSchema.shape).sort());
    for (const key of RUNTIME_KEYS) expect(keys).toContain(key);
  });
});
