import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildServer } from "../../apps/server/src/app";
import { createApplication, type Application } from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";
import { routedProvider } from "../mocks/routed-provider";

const KEY = "setup-key";
const auth = { authorization: `Bearer ${KEY}` };

const article = "## One\n\nText one.\n\n## Two\n\nText two.\n\n## Three\n\nText three.";
const llm = () =>
  routedProvider({
    planner: [JSON.stringify(["One", "Two", "Three"])],
    writer: [article],
    editor: [JSON.stringify({ editedText: `${article}\n\nMore.`, changesSummary: "ok" })],
    seo: [
      JSON.stringify({
        title: "Bread at home",
        metaDescription: "Baking bread at home",
        slug: "bread-at-home",
        h1: "Bread at home",
        headings: [{ level: "H2", text: "One" }]
      })
    ],
    classification: [JSON.stringify({ category: "Food", tags: [] })]
  });

describe("setup wizard API (ADR-057)", () => {
  let dir: string;
  let application: Application;
  let provider: ReturnType<typeof llm>;
  const open: Array<{ close(): Promise<unknown> }> = [];

  async function server(extra: Record<string, string> = {}) {
    const environment = {
      OPENBLOG_MEMORY_DB_PATH: path.join(dir, "memory.db"),
      OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
      OPENBLOG_DATA_DIR: path.join(dir, "data"),
      OPENBLOG_LOG_LEVEL: "fatal",
      OPENBLOG_TAXONOMY_CATEGORIES: "Food",
      OPENBLOG_QUALITY_MIN_WORDS: "1",
      OPENBLOG_QUALITY_MIN_H2: "0",
      OPENBLOG_QUALITY_MIN_OUTLINE_COVERAGE: "0",
      OPENBLOG_QUALITY_MIN_EDIT_RATIO: "0.0001",
      OPENBLOG_QUALITY_MAX_ATTEMPTS: "0",
      ...extra
    };
    provider = llm();
    application = await createApplication(loadEnv(environment), {
      environment,
      llm: provider as never
    });
    const app = await buildServer({
      application,
      apiKey: KEY,
      dashboardRoot: false,
      fetchPrices: async () =>
        new Map([
          ["deepseek/deepseek-v4.1-flash", { prompt: 0.12, completion: 0.48 }],
          ["anthropic/claude-haiku-5.5", { prompt: 0.1, completion: 0.5 }],
          ["anthropic/claude-sonnet-5.5", { prompt: 2, completion: 10 }]
        ])
    });
    open.push(app);
    return app;
  }

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "openblog-setup-"));
  });

  afterEach(async () => {
    await Promise.all(open.splice(0).map((app) => app.close()));
    rmSync(dir, { force: true, recursive: true });
  });

  it("offers the presets with cost per article and per month", async () => {
    const app = await server();
    const response = await app.inject({
      method: "GET",
      url: "/setup/presets?perWeek=3",
      headers: auth
    });
    const body = response.json() as {
      pricesAvailable: boolean;
      presets: Array<{ id: string; models: unknown; costPerArticle: number; costPerMonth: number }>;
    };
    expect(body.pricesAvailable).toBe(true);
    const balanced = body.presets.find((preset) => preset.id === "balanced")!;
    expect(balanced.costPerMonth).toBeCloseTo(balanced.costPerArticle * 13, 6);
    // No Opus in the price list: Quality falls back to Sonnet for the writer.
    expect(body.presets.find((preset) => preset.id === "quality")!.models).toMatchObject({
      OPENBLOG_MODEL_WRITER: "anthropic/claude-sonnet-5.5"
    });
    expect((await app.inject({ method: "GET", url: "/setup/presets" })).statusCode).toBe(401);
  });

  it("writes a trial article with the stored settings and keeps nothing", async () => {
    const app = await server();
    application.settings!.update(
      { OPENBLOG_SUBJECTS: "Bread\nCoffee", OPENBLOG_TONE: "Like a friend" },
      { author: "dashboard" }
    );
    const started = await app.inject({
      method: "POST",
      url: "/setup/trial",
      headers: auth,
      payload: {}
    });
    expect(started.statusCode).toBe(202);
    const { jobId, topic } = started.json() as { jobId: string; topic: string };
    expect(topic).toBe("Bread");
    expect(
      (await app.inject({ method: "POST", url: "/setup/trial", headers: auth, payload: {} }))
        .statusCode
    ).toBe(409);

    let job: { status: string; result?: Record<string, unknown> } = { status: "running" };
    for (let i = 0; i < 100 && job.status === "running"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      job = (
        await app.inject({ method: "GET", url: `/setup/trial/${jobId}`, headers: auth })
      ).json();
    }
    expect(job.status).toBe("done");
    expect(job.result).toMatchObject({
      title: "Bread at home",
      metaDescription: "Baking bread at home",
      category: "Food"
    });
    expect(String(job.result!.markdown)).toContain("## One");
    // The stored tone is the default of every brief: the writer was asked for it.
    expect(provider.prompts.some((entry) => entry.prompt.includes("Like a friend"))).toBe(true);
    // Nothing stored, nothing published.
    expect(await application.listRuns()).toEqual([]);
  });

  it("refuses a trial without a topic or subjects", async () => {
    const app = await server();
    const response = await app.inject({
      method: "POST",
      url: "/setup/trial",
      headers: auth,
      payload: {}
    });
    expect(response.json()).toMatchObject({ code: "no_topic" });
  });

  it("reports the status page with the rhythm and the problems in plain words", async () => {
    const app = await server();
    const empty = (await app.inject({ method: "GET", url: "/overview", headers: auth })).json() as {
      problems: string[];
      autopilot: { enabled: boolean };
    };
    expect(empty.autopilot.enabled).toBe(false);
    expect(empty.problems.join(" ")).toContain("subjects are not set");

    application.settings!.update(
      {
        OPENBLOG_SUBJECTS: "Bread",
        OPENBLOG_SCHEDULER_ENABLED: "true",
        OPENBLOG_PUBLISH_DAYS: "mon",
        OPENBLOG_PUBLISH_TIME: "09:00",
        OPENBLOG_TIMEZONE: "Europe/Rome",
        OPENBLOG_MAX_COST_PER_MONTH: "5"
      },
      { author: "dashboard" }
    );
    const overview = (
      await app.inject({ method: "GET", url: "/overview", headers: auth })
    ).json() as {
      autopilot: { enabled: boolean };
      rhythm: { nextSlot: string; timezone: string };
      month: { cap: number };
      problems: string[];
    };
    expect(overview.autopilot.enabled).toBe(true);
    expect(overview.rhythm.timezone).toBe("Europe/Rome");
    expect(new Date(overview.rhythm.nextSlot).getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(overview.month.cap).toBe(5);
    expect(overview.problems.join(" ")).not.toContain("subjects");
  });
});
