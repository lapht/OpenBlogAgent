// Smoke test of the dashboard in a real browser against a real server (fake provider, markdown
// publisher in a temporary directory). Needs `npm run build` (the dashboard's dist) and a
// Chromium for playwright-core: `npx playwright-core install --only-shell chromium`.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildServer } from "../../apps/server/src/app";
import { createApplication } from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";

const API_KEY = "browser-smoke-key";
/** Set to a directory to save screenshots of the views (light and dark) for the docs. */
const SCREENSHOTS = process.env.OPENBLOG_SCREENSHOTS_DIR;

async function snap(page: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({
      path: path.join(SCREENSHOTS, `${name}-${scheme}.png`),
      fullPage: true
    });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

const replies = () => [
  JSON.stringify(["Intro", "Body", "Conclusion"]),
  "## Intro\n\nArticle body with a [link](https://example.com).",
  JSON.stringify({
    editedText: "## Intro\n\nEdited body, **reviewed**.",
    changesSummary: "tidied"
  }),
  JSON.stringify({
    title: "A title",
    metaDescription: "A description",
    slug: "a-title",
    h1: "A H1",
    headings: [{ level: "H2", text: "Intro" }]
  }),
  JSON.stringify({ category: "News", tags: ["alpha"] })
];

describe("dashboard in a browser", () => {
  let dir: string;
  let browser: Browser;
  let page: Page;
  let baseUrl: string;
  let close: () => Promise<unknown>;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "openblog-browser-"));
    // First run, then the revision: writer, editor, SEO, classification again.
    const script = [...replies(), ...replies().slice(1)];
    let cursor = 0;
    const llm = {
      id: "fake",
      async generate() {
        return { text: script[cursor++] ?? "{}", model: "fake-model", usage: { totalTokens: 10 } };
      }
    };
    const application = await createApplication(
      loadEnv({
        OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
        OPENBLOG_MEMORY_DB_PATH: path.join(dir, "memory.db"),
        OPENBLOG_LOG_LEVEL: "fatal",
        OPENBLOG_TAXONOMY_CATEGORIES: "News",
        OPENBLOG_TAXONOMY_TAGS: "alpha",
        OPENBLOG_QUALITY_MIN_WORDS: "1",
        OPENBLOG_QUALITY_MIN_H2: "0",
        OPENBLOG_QUALITY_MIN_OUTLINE_COVERAGE: "0",
        OPENBLOG_QUALITY_MIN_EDIT_RATIO: "0.0001",
        OPENBLOG_QUALITY_MAX_ATTEMPTS: "0"
      }),
      { llm }
    );
    const app = await buildServer({
      application,
      apiKey: API_KEY,
      // As on a first start: the dashboard offers the generated key once.
      firstRunApiKey: API_KEY,
      dashboardRoot: path.join(__dirname, "../../apps/dashboard/dist")
    });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    close = () => app.close();

    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    page.on("pageerror", (error) => {
      throw error;
    });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await close?.();
    rmSync(dir, { force: true, recursive: true });
  });

  it("starts a run, revises it from needs_review and approves it", async () => {
    // First-run screen: the generated key is shown once and kept in the browser.
    await page.goto(`${baseUrl}/`);
    await expect.poll(() => page.locator("h1").textContent()).toBe("Welcome to OpenBlogAgent");
    expect(await page.inputValue("input[name=apiKey]")).toBe(API_KEY);
    await page.click("button:has-text('Continue')");
    await page.waitForSelector("text=No runs yet.");

    // New run with a keyword the fake article never uses: the gate parks it for review.
    await page.click("a:has-text('Start the first run')");
    await page.fill("input[name=topic]", "Browser smoke");
    await page.click("summary");
    await page.fill("input[name=targetKeyword]", "zebra");
    await page.click("button:has-text('Start run')");
    await page.waitForSelector(".status-line [data-status=needs_review]", { timeout: 20_000 });

    // The reviewer sees the article, its metadata and why the gate failed.
    expect(await page.locator(".preview h2").first().textContent()).toBe("Intro");
    expect(await page.locator(".preview strong").first().textContent()).toBe("reviewed");
    expect(await page.locator(".violations").textContent()).toContain("keyword_missing_in_title");
    expect(await page.locator(".steps tbody tr").count()).toBeGreaterThan(5);
    await snap(page, "run-needs-review");

    // Revise: back to the writer with feedback; the page follows the queued run by itself.
    await page.fill("form[data-action=revise] textarea", "Use the keyword in the title");
    await page.click("form[data-action=revise] button");
    await page.waitForSelector(".decisions li:has-text('Use the keyword in the title')", {
      timeout: 20_000
    });
    await page.waitForSelector(".status-line [data-status=needs_review]", { timeout: 20_000 });

    // Approve: the gate still fails, so the dashboard asks for an override reason.
    await page.click("form[data-action=approve] button");
    expect(await page.getAttribute("form[data-action=approve] textarea", "aria-invalid")).toBe(
      "true"
    );
    await page.fill("form[data-action=approve] textarea", "Keyword is fine as is");
    await page.click("form[data-action=approve] button");
    await page.waitForSelector(".status-line [data-status=published]", { timeout: 20_000 });

    // Back on the list, the run is published; a narrow screen still shows it.
    await page.click("a.back");
    await page.waitForSelector("tr[data-run] [data-status=published]");
    await snap(page, "runs");
    await page.setViewportSize({ width: 375, height: 800 });
    expect(await page.locator("tr[data-run] .topic a").textContent()).toBe("Browser smoke");
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(overflow).toBe(false);
    await snap(page, "runs-narrow");
  }, 90_000);
});
