import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildServer } from "../../apps/server/src/app";
import { runCli } from "../../apps/cli/src/run";
import { createApplication, openSettings, type Application } from "../../packages/app/src";
import {
  BOOTSTRAP_KEYS,
  loadEnv,
  resolveSettings,
  RUNTIME_KEYS,
  SettingsValidationError,
  validateStoredSettings
} from "../../packages/config/src";
import { runStorageMigrations } from "../../packages/storage/src/database";
import { agentOf, routedProvider } from "../mocks/routed-provider";

const outline = JSON.stringify(["Intro", "Body", "Conclusion"]);
const seo = JSON.stringify({
  title: "A title",
  metaDescription: "A description",
  slug: "a-title",
  h1: "A H1",
  headings: [{ level: "H2", text: "Intro" }]
});

/** Replies per agent (routed by prompt); the writer can fail once; `hold` pauses every call. */
function recordingProvider(options: { failWriterOnce?: boolean } = {}) {
  let writerFailed = !options.failWriterOnce;
  let gate: Promise<void> | undefined;
  let release: () => void = () => undefined;
  const routed = routedProvider({
    planner: [outline],
    writer: ["Article body"],
    editor: [JSON.stringify({ editedText: "Edited body", changesSummary: "tidied" })],
    seo: [seo],
    classification: [JSON.stringify({ category: "News", tags: ["alpha"] })]
  });
  return {
    get prompts() {
      return routed.prompts.map((entry) => entry.prompt);
    },
    reset: () => void routed.prompts.splice(0),
    writerModels: () => routed.modelsOf("writer"),
    hold() {
      gate = new Promise((resolve) => (release = resolve));
    },
    release: () => release(),
    provider: {
      id: "fake",
      async generate(request: { prompt: string; model?: string }) {
        await gate;
        if (!writerFailed && agentOf(request.prompt) === "writer") {
          writerFailed = true;
          throw new Error("provider down");
        }
        return routed.generate(request);
      }
    }
  };
}

describe("runtime settings", () => {
  let dir: string;
  const open: Array<{ dispose?(): Promise<void>; close?(): Promise<unknown> }> = [];

  const baseEnv = () => ({
    OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
    OPENBLOG_MEMORY_DB_PATH: path.join(dir, "memory.db"),
    OPENBLOG_LOG_LEVEL: "fatal",
    OPENBLOG_TAXONOMY_CATEGORIES: "News",
    OPENBLOG_QUALITY_MIN_WORDS: "1",
    OPENBLOG_QUALITY_MIN_H2: "0",
    OPENBLOG_QUALITY_MIN_OUTLINE_COVERAGE: "0",
    OPENBLOG_QUALITY_MIN_EDIT_RATIO: "0.0001",
    OPENBLOG_QUALITY_MAX_ATTEMPTS: "0"
  });

  async function application(
    llm: ReturnType<typeof recordingProvider>["provider"],
    environment: Record<string, string> = baseEnv()
  ): Promise<Application> {
    const app = await createApplication(loadEnv(environment), { llm, environment });
    open.push(app);
    return app;
  }

  async function store(changes: Record<string, string | null>, environment = baseEnv()) {
    const handle = await openSettings(loadEnv(environment), environment);
    try {
      return handle.settings.update(changes, { author: "cli", note: "test" });
    } finally {
      await handle.close();
    }
  }

  const languageOf = (prompts: string[], topic: string) =>
    prompts
      .filter((prompt) => prompt.includes(topic))
      .map((prompt) => /Write the section titles in (\w+)/.exec(prompt)?.[1])
      .find(Boolean);

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "openblog-settings-"));
  });

  afterEach(async () => {
    for (const item of open.splice(0)) {
      await item.close?.();
      await item.dispose?.();
    }
    rmSync(dir, { force: true, recursive: true });
  });

  describe("precedence and validation", () => {
    it("splits bootstrap, credential and runtime keys", () => {
      expect(BOOTSTRAP_KEYS).toContain("OPENBLOG_PORT");
      expect(RUNTIME_KEYS).toContain("OPENBLOG_PUBLICATION_POLICY");
      expect(RUNTIME_KEYS).not.toContain("OPENBLOG_MEMORY_DB_PATH");
      expect(RUNTIME_KEYS).not.toContain("OPENROUTER_API_KEY");
    });

    it("takes env over stored over default, and locks env fields", () => {
      const { config, fields } = resolveSettings(
        { OPENBLOG_CONTENT_LANGUAGE: "de" },
        { OPENBLOG_CONTENT_LANGUAGE: "it", OPENBLOG_QUALITY_MAX_ATTEMPTS: "4" }
      );
      expect(config.OPENBLOG_CONTENT_LANGUAGE).toBe("de");
      expect(config.OPENBLOG_QUALITY_MAX_ATTEMPTS).toBe(4);
      expect(config.OPENBLOG_PUBLICATION_POLICY).toBe("draft");
      const field = (key: string) => fields.find((entry) => entry.key === key)!;
      expect(field("OPENBLOG_CONTENT_LANGUAGE")).toMatchObject({ source: "env", locked: true });
      expect(field("OPENBLOG_QUALITY_MAX_ATTEMPTS")).toMatchObject({
        source: "stored",
        locked: false,
        value: 4
      });
      expect(field("OPENBLOG_PUBLICATION_POLICY")).toMatchObject({ source: "default" });
    });

    it("never takes a bootstrap value from the store", () => {
      const { config } = resolveSettings({}, { OPENBLOG_PORT: "9999" });
      expect(config.OPENBLOG_PORT).toBe(3000);
    });

    it("rejects invalid, locked, bootstrap, credential and unknown keys with the Zod reason", () => {
      const reject = (settings: Record<string, unknown>, environment = {}) => {
        try {
          validateStoredSettings(settings, { environment });
        } catch (error) {
          expect(error).toBeInstanceOf(SettingsValidationError);
          return (error as SettingsValidationError).issues.join("\n");
        }
        throw new Error("accepted");
      };
      expect(reject({ OPENBLOG_QUALITY_MAX_ATTEMPTS: "-1" })).toMatch(
        /OPENBLOG_QUALITY_MAX_ATTEMPTS: Number must be greater than or equal to 0/
      );
      expect(reject({ OPENBLOG_PUBLICATION_POLICY: "yolo" })).toMatch(/Invalid enum value/);
      expect(reject({ OPENBLOG_PORT: "1" })).toMatch(/bootstrap/);
      expect(reject({ OPENROUTER_API_KEY: "x" })).toMatch(/credential/);
      expect(reject({ NOPE: "x" })).toMatch(/unknown setting/);
      expect(
        reject({ OPENBLOG_CONTENT_LANGUAGE: "it" }, { OPENBLOG_CONTENT_LANGUAGE: "en" })
      ).toMatch(/locked/);
    });
  });

  it("migrates: settings_versions and workflows.settings_version", () => {
    const db = new Database(":memory:");
    runStorageMigrations(db);
    const columns = (table: string) =>
      (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
    expect(columns("settings_versions")).toEqual([
      "id",
      "settings_json",
      "created_at",
      "author",
      "note"
    ]);
    expect(columns("workflows")).toContain("settings_version");
    db.close();
  });

  it("with only environment variables, runs have no settings version and behave as before", async () => {
    const llm = recordingProvider();
    const app = await application(llm.provider);
    const result = await app.workflow.run({ topic: "Topic A" });
    expect(result.status).toBe("awaiting_approval");
    expect(app.settings?.activeVersion()).toBeNull();
    const [run] = await app.listRuns();
    expect(run!.settingsVersion).toBeNull();
    expect(languageOf(llm.prompts, "Topic A")).toBe("English");
  });

  it("applies a stored change to the next run without a restart; a running run keeps its snapshot", async () => {
    const v1 = await store({ OPENBLOG_MODEL_WRITER: "model-one", OPENBLOG_CONTENT_LANGUAGE: "en" });
    const llm = recordingProvider();
    const app = await application(llm.provider);

    // Run A is held at its first call (the planner), then the active version changes.
    llm.hold();
    const pending = await app.workflow.begin({ topic: "Topic A" });
    const first = pending.execute();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const v2 = await store({ OPENBLOG_MODEL_WRITER: "model-two", OPENBLOG_CONTENT_LANGUAGE: "it" });
    llm.release();
    await first;
    expect(llm.writerModels()).toEqual(["model-one"]);

    llm.reset();
    await app.workflow.run({ topic: "Topic B" });
    expect(llm.writerModels()).toEqual(["model-two"]);
    expect(languageOf(llm.prompts, "Topic B")).toBe("Italian");

    const runs = await app.listRuns();
    expect(runs.find((run) => run.topic === "Topic A")!.settingsVersion).toBe(v1.id);
    expect(runs.find((run) => run.topic === "Topic B")!.settingsVersion).toBe(v2.id);
  });

  it("resumes a run with the settings version it started with", async () => {
    const v1 = await store({ OPENBLOG_MODEL_WRITER: "model-one" });
    const llm = recordingProvider({ failWriterOnce: true });
    const app = await application(llm.provider);

    await expect(app.workflow.run({ topic: "Topic A" })).rejects.toThrow(/provider down/);
    const [failed] = await app.listRuns();
    expect(failed!.status).toBe("failed");

    await store({ OPENBLOG_MODEL_WRITER: "model-two" });
    llm.reset();
    const resumed = await app.workflow.resume(failed!.workflowId);
    expect(resumed.status).toBe("awaiting_approval");
    expect(llm.writerModels()).toEqual(["model-one"]);
    expect((await app.getRun(failed!.workflowId))!.settingsVersion).toBe(v1.id);

    // A new run takes the active version.
    llm.reset();
    await app.workflow.run({ topic: "Topic B" });
    expect(llm.writerModels()).toEqual(["model-two"]);
  });

  it("lets an environment variable win over a stored value", async () => {
    await store({ OPENBLOG_CONTENT_LANGUAGE: "it" });
    const llm = recordingProvider();
    const environment = { ...baseEnv(), OPENBLOG_CONTENT_LANGUAGE: "de" };
    const app = await application(llm.provider, environment);
    await app.workflow.run({ topic: "Topic A" });
    expect(languageOf(llm.prompts, "Topic A")).toBe("German");
    const field = app.settings!.show().fields.find((f) => f.key === "OPENBLOG_CONTENT_LANGUAGE");
    expect(field).toMatchObject({ source: "env", locked: true, value: "de" });
  });

  it("shows the settings version in GET /runs/{id}", async () => {
    const version = await store({ OPENBLOG_CONTENT_LANGUAGE: "it" });
    const llm = recordingProvider();
    const app = await application(llm.provider);
    const server = await buildServer({ application: app, apiKey: "k" });
    open.push(server);
    const result = await app.workflow.run({ topic: "Topic A" });
    const response = await server.inject({
      method: "GET",
      url: `/runs/${result.workflowId}`,
      headers: { authorization: "Bearer k" }
    });
    expect(response.json()).toMatchObject({ settingsVersion: version.id });
  });

  describe("openblog config", () => {
    const cli = async (argv: string[], environment = baseEnv()) => {
      const out: string[] = [];
      const code = await runCli({
        argv,
        env: environment,
        stdout: (text) => out.push(text),
        stderr: (text) => out.push(text)
      });
      return { code, out: out.join("\n") };
    };

    it("sets, shows, unsets, lists history, exports and imports", async () => {
      expect(
        (await cli(["config", "set", "OPENBLOG_CONTENT_LANGUAGE", "it", "--note", "go"])).code
      ).toBe(0);
      const shown = JSON.parse((await cli(["config", "show", "--json"])).out) as {
        version: number;
        fields: Array<{
          key: string;
          source: string;
          value?: unknown;
          secret?: boolean;
          set?: boolean;
        }>;
      };
      expect(shown.version).toBe(1);
      expect(shown.fields.find((f) => f.key === "OPENBLOG_CONTENT_LANGUAGE")).toMatchObject({
        source: "stored",
        value: "it"
      });

      const exported = JSON.parse((await cli(["config", "export"])).out) as Record<string, string>;
      expect(exported).toEqual({ OPENBLOG_CONTENT_LANGUAGE: "it" });

      expect((await cli(["config", "unset", "OPENBLOG_CONTENT_LANGUAGE"])).code).toBe(0);
      const file = path.join(dir, "settings.yaml");
      writeFileSync(file, "OPENBLOG_REVIEW_MIN_SCORE: 8\nOPENBLOG_PUBLICATION_POLICY: draft\n");
      expect((await cli(["config", "import", file])).code).toBe(0);

      const history = JSON.parse((await cli(["config", "history", "--json"])).out) as {
        versions: Array<{ id: number; author: string; note: string | null; settings: object }>;
      };
      expect(history.versions.map((v) => [v.id, v.author, v.note])).toEqual([
        [3, "import", null],
        [2, "cli", null],
        [1, "cli", "go"]
      ]);
      expect(history.versions[0]!.settings).toEqual({
        OPENBLOG_REVIEW_MIN_SCORE: "8",
        OPENBLOG_PUBLICATION_POLICY: "draft"
      });
    });

    it("rejects an invalid value at write time with the Zod error and stores nothing", async () => {
      const result = await cli(["config", "set", "OPENBLOG_REVIEW_MIN_SCORE", "11", "--json"]);
      expect(result.code).toBe(1);
      expect(JSON.parse(result.out)).toMatchObject({
        error: {
          code: "invalid_settings",
          message: expect.stringMatching(
            /OPENBLOG_REVIEW_MIN_SCORE: Number must be less than or equal to 10/
          )
        }
      });
      expect(JSON.parse((await cli(["config", "history", "--json"])).out).versions).toEqual([]);
    });

    it("refuses a field locked by the environment, and masks secrets", async () => {
      const environment = {
        ...baseEnv(),
        OPENBLOG_CONTENT_LANGUAGE: "en",
        OPENROUTER_API_KEY: "sk-secret-value"
      };
      const locked = await cli(["config", "set", "OPENBLOG_CONTENT_LANGUAGE", "it"], environment);
      expect(locked.code).toBe(1);
      expect(locked.out).toMatch(/locked/);

      const shown = await cli(["config", "show"], environment);
      expect(shown.out).not.toContain("sk-secret-value");
      expect(shown.out).toMatch(/OPENROUTER_API_KEY\s+env\s+credential\s+\(set\)/);
      const json = await cli(["config", "show", "--json"], environment);
      expect(json.out).not.toContain("sk-secret-value");
    });
  });
});
