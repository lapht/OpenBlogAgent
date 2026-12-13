// The setup wizard in a real browser (ADR-057): from an empty container to a started autopilot,
// with a local OpenAI-compatible endpoint and the Markdown publisher, without touching variables.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildServer } from "../../apps/server/src/app";
import { createApplication, type Application } from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";
import { agentOf } from "../mocks/routed-provider";

const KEYWORD_FREE_ARTICLE = [
  "## Why it matters",
  "",
  "Sourdough rewards patience. A starter, flour, water and salt are all it takes.",
  "",
  "## How to start",
  "",
  "Feed the starter twice a day and keep it warm.",
  "",
  "## When to bake",
  "",
  "Bake when the dough has doubled."
].join("\n");

function replyFor(prompt: string): string {
  if (prompt.includes("Reply with the single word OK")) return "OK";
  switch (agentOf(prompt)) {
    case "planner":
      return JSON.stringify(["Why it matters", "How to start", "When to bake"]);
    case "writer":
      return KEYWORD_FREE_ARTICLE;
    case "editor":
      return JSON.stringify({
        editedText: `${KEYWORD_FREE_ARTICLE}\n\nBake when it doubles.`,
        changesSummary: "tidied"
      });
    case "seo":
      return JSON.stringify({
        title: "Sourdough at home",
        metaDescription: "How to bake sourdough bread at home",
        slug: "sourdough-at-home",
        h1: "Sourdough at home",
        headings: [{ level: "H2", text: "Why it matters" }]
      });
    default:
      return JSON.stringify({ category: "Food", tags: ["bread"] });
  }
}

describe("setup wizard in a browser", () => {
  let dir: string;
  let browser: Browser;
  let page: Page;
  let baseUrl: string;
  let close: () => Promise<unknown>;
  let model: Server;
  let modelUrl: string;
  let application: Application;
  let setupCode: string | undefined;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "openblog-wizard-"));
    model = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const { messages, model: name } = JSON.parse(body) as {
          messages: Array<{ content: string }>;
          model: string;
        };
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            model: name,
            choices: [
              { message: { content: replyFor(messages.map((m) => m.content).join("\n")) } }
            ],
            usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500, cost: 0.001 }
          })
        );
      });
    });
    await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    const address = model.address();
    modelUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/v1`;

    // A fresh install: only the test's paths and a lenient gate.
    const environment = {
      OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
      OPENBLOG_MEMORY_DB_PATH: path.join(dir, "memory.db"),
      OPENBLOG_DATA_DIR: path.join(dir, "data"),
      OPENBLOG_LOG_LEVEL: "fatal",
      OPENBLOG_TAXONOMY_CATEGORIES: "Food",
      OPENBLOG_QUALITY_MIN_WORDS: "1",
      OPENBLOG_QUALITY_MIN_H2: "0",
      OPENBLOG_QUALITY_MIN_OUTLINE_COVERAGE: "0",
      OPENBLOG_QUALITY_MIN_EDIT_RATIO: "0.0001",
      OPENBLOG_QUALITY_MAX_ATTEMPTS: "0"
    };
    application = await createApplication(loadEnv(environment), { environment });
    const app = await buildServer({
      application,
      onSetupCode: (code) => {
        setupCode = code;
      },
      // No network: OpenRouter's price list for the presets.
      fetchPrices: async () =>
        new Map([
          ["deepseek/deepseek-v4.1-flash", { prompt: 0.12, completion: 0.48 }],
          ["anthropic/claude-haiku-5.5", { prompt: 0.1, completion: 0.5 }],
          ["anthropic/claude-sonnet-5.5", { prompt: 2, completion: 10 }],
          ["anthropic/claude-opus-5.5", { prompt: 4, completion: 20 }]
        ]),
      dashboardRoot: path.join(__dirname, "../../apps/dashboard/dist")
    });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const serverAddress = app.server.address();
    baseUrl = `http://127.0.0.1:${typeof serverAddress === "object" && serverAddress ? serverAddress.port : 0}`;
    close = () => app.close();

    browser = await chromium.launch();
    // Phone width: the wizard must work on the device people set it up from.
    page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await close?.();
    await new Promise((resolve) => model?.close(resolve));
    rmSync(dir, { force: true, recursive: true });
  });

  const noHorizontalScroll = async () =>
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    ).toBeLessThanOrEqual(0);

  it("goes from a fresh container to a running autopilot", async () => {
    await page.goto(`${baseUrl}/`);
    await page.waitForSelector("input[name=code]");
    await page.fill("input[name=code]", setupCode!);
    await page.fill("input[name=password]", "a long password");
    await page.fill("input[name=confirm]", "a long password");
    await page.click("button:has-text('Continue')");

    // 1. The blog.
    await page.waitForSelector("text=Step 1 of 5");
    await noHorizontalScroll();
    await page.selectOption("select[name=language]", "it");
    await page.click("button:has-text('Save and continue')");
    await page.waitForSelector("text=Write at least one subject.");
    await page.fill("textarea[name=subjects]", "Sourdough baking\nHome coffee, roasting");
    await page.selectOption("select[name=tone]", "");
    await page.fill("input[name=tone-other]", "Like a friend in the kitchen");
    await page.click("button:has-text('Save and continue')");

    // 2. The AI service: presets with estimates, then an OpenAI-compatible endpoint, tested.
    await page.waitForSelector("text=Step 2 of 5");
    await page.waitForSelector(".preset >> text=Balanced");
    expect(await page.locator(".preset").first().textContent()).toMatch(/per article/);
    await page.check("input[value=openai-compatible]");
    await page.fill("input[name=compatibleUrl]", modelUrl);
    await page.fill("input[name=compatibleKey]", "sk-from-the-wizard");
    await page.fill("input[name=compatibleModel]", "fake-model");
    await page.click("button:has-text('Test the connection')");
    await page.waitForSelector(".test-result.ok");
    await noHorizontalScroll();
    await page.click("button:has-text('Save and continue')");

    // 3. Where to publish: files, tested; cover images are optional and explained (ADR-066).
    await page.waitForSelector("text=Step 3 of 5");
    await page.check("input[value=markdown]");
    // Only the chosen target's fields are shown.
    expect(await page.isVisible("input[name=wpUrl]")).toBe(false);
    expect(await page.isVisible("input[name=ghostKey]")).toBe(false);
    await page.click("summary:has-text('Cover images')");
    await page.waitForSelector("text=https://www.pexels.com/api/");
    await page.waitForSelector("text=https://dash.cloudflare.com/sign-up");
    expect(await page.inputValue("select[name=imageStrategy]")).toBe("stock-then-ai");
    await noHorizontalScroll();
    await page.click("button:has-text('Test the connection')");
    await page.waitForSelector(".test-result.ok");
    await page.click("button:has-text('Save and continue')");

    // 4. Rhythm and budget: days follow the number per week.
    await page.waitForSelector("text=Step 4 of 5");
    await page.selectOption("select[name=perWeek]", "2");
    expect(await page.isChecked("input[name=day-tue]")).toBe(true);
    expect(await page.isChecked("input[name=day-thu]")).toBe(true);
    expect(await page.isChecked("input[name=day-mon]")).toBe(false);
    await page.fill("input[name=cap]", "5");
    await noHorizontalScroll();
    await page.click("button:has-text('Save and continue')");

    // 5. A trial article, published nowhere, then start.
    await page.waitForSelector("text=Step 5 of 5");
    await page.click("button:has-text('Write a test article')");
    await page.waitForSelector("text=It passed every check", { timeout: 30_000 });
    expect(await page.locator(".preview h2").first().textContent()).toBe("Why it matters");
    expect(await page.locator(".trial-cost").textContent()).toMatch(/It cost \$/);
    expect((await application.listRuns()).length).toBe(0); // nothing kept
    await page.click("button:has-text('Start the autopilot')");

    // Home: the status page.
    await page.waitForSelector("text=Autopilot is on");
    await page.waitForSelector("text=Next article:");
    await noHorizontalScroll();

    const config = application.config;
    expect(config.OPENBLOG_SCHEDULER_ENABLED).toBe(true);
    expect(config.OPENBLOG_AUTOPILOT).toBe(true);
    expect(config.OPENBLOG_CONTENT_LANGUAGE).toBe("it");
    expect(config.OPENBLOG_SUBJECTS).toBe("Sourdough baking\nHome coffee\nroasting");
    expect(config.OPENBLOG_TONE).toBe("Like a friend in the kitchen");
    expect(config.OPENBLOG_PROVIDERS).toEqual(["openai-compatible"]);
    expect(config.OPENBLOG_POSTS_PER_WEEK).toBe(2);
    expect(config.OPENBLOG_PUBLISH_DAYS).toEqual(["tue", "thu"]);
    expect(config.OPENBLOG_MAX_COST_PER_MONTH).toBe(5);
    expect(config.OPENBLOG_PUBLICATION_POLICY).toBe("publish_if_gate_passes");
    expect(application.access!.status().setupCompleted).toBe(true);
    expect(await page.content()).not.toContain("sk-from-the-wizard");

    // Pause from the home page.
    await page.click("button:has-text('Pause')");
    await page.waitForSelector("text=Autopilot is paused");
    await application.refresh();
    expect(application.config.OPENBLOG_SCHEDULER_ENABLED).toBe(false);
  }, 120_000);
});
