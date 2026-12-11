#!/usr/bin/env node
// Regenerates the dashboard screenshots of the docs and the site from a demo database:
//   npm run build && npm run docs:screenshots
// Runs a real server with a scripted provider (no network, no key) and a temporary database, then
// captures the views with playwright-core's Chromium (`npx playwright-core install --only-shell
// chromium` once). Writes docs/img/dashboard-*.png and site/img/social-preview.png.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
process.env.OPENBLOG_LOG_LEVEL = "fatal";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const { createApplication } = require(join(root, "packages/app/dist/index.js"));
const { loadEnv } = require(join(root, "packages/config/dist/index.js"));
const { buildServer } = require(join(root, "apps/server/dist/app.js"));

const API_KEY = "demo-key";
const IMG = join(root, "docs/img");
const NOW = new Date("2026-12-01T09:30:00Z");

/** Demo articles: topic, title, keyword, category, tags. */
const ARTICLES = [
  [
    "Cache invalidation strategies for APIs",
    "Cache invalidation for APIs: TTLs, events and tags",
    "cache invalidation",
    "Engineering",
    ["caching", "api"]
  ],
  [
    "Running local LLMs for technical writing",
    "Local LLMs for technical writing: a practical setup",
    "local LLMs",
    "AI",
    ["llm", "writing"]
  ],
  [
    "Observability basics for small teams",
    "Observability on a budget: logs, metrics and traces",
    "observability",
    "Operations",
    ["monitoring"]
  ],
  [
    "Choosing a static site generator in 2026",
    "Static site generators in 2026: what still matters",
    "static site generator",
    "Web",
    ["web", "tooling"]
  ]
];

let current = ARTICLES[0];
const SENTENCES = [
  "Start from the problem the reader has today, not from the tool.",
  "Measure before changing anything, so the result can be compared.",
  "Change one thing at a time and write down what you expect to see.",
  "Small teams win by keeping the number of moving parts low.",
  "A short feedback loop beats a perfect plan made in advance.",
  "Document the decision next to the code that depends on it.",
  "Automate the boring check first, then the risky one.",
  "Prefer defaults that fail safely over options nobody reads.",
  "Review the numbers again a week later, when the novelty is gone.",
  "Keep an escape hatch for the cases the happy path ignores.",
  "Explain the trade-off in one sentence or reconsider it.",
  "Name things after what they do, not after how they are built."
];
const paragraph = (seed, keyword) =>
  [0, 1, 2, 3].map((offset) => SENTENCES[(seed * 5 + offset * 7) % SENTENCES.length]).join(" ") +
  (seed % 3 === 1
    ? ` This is where ${keyword} pays off in practice.`
    : ` Step ${seed} builds on the previous one.`);
const headingsOf = (keyword) => [
  `Why ${keyword} matters`,
  "How it works",
  "Trade-offs",
  "A checklist"
];
const body = (topic, keyword) =>
  `${keyword[0].toUpperCase()}${keyword.slice(1)} is easier than it looks. This guide covers ${topic.toLowerCase()} with examples you can reuse.\n\n` +
  headingsOf(keyword)
    .map(
      (heading, index) =>
        `## ${heading}\n\n${paragraph(index * 3 + 1, keyword)}\n\n${paragraph(index * 3 + 2, keyword)}\n\n${paragraph(index * 3 + 3, keyword)}`
    )
    .join("\n\n");

/** Replies by agent, recognized from the prompt like the tests' routed provider. */
function reply(prompt) {
  const [topic, title, keyword, category, tags] = current;
  if (prompt.includes("blog writer")) return body(topic, keyword).replace("easier", "simpler");
  if (prompt.includes("experienced editor")) {
    return JSON.stringify({
      editedText: body(topic, keyword),
      changesSummary: "Tightened the introduction and removed repetition."
    });
  }
  if (prompt.includes("outline")) return JSON.stringify(headingsOf(keyword));
  if (prompt.includes("SEO")) {
    return JSON.stringify({
      title,
      metaDescription: `A practical guide to ${keyword}: what it is, how it works and the trade-offs to know.`,
      slug: title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, ""),
      h1: title,
      headings: headingsOf(keyword).map((text) => ({ level: "H2", text }))
    });
  }
  return JSON.stringify({ category, tags });
}

const feed = `<?xml version="1.0"?><rss version="2.0"><channel><title>Engineering notes</title>
${[
  ["Postgres 18 ships asynchronous I/O", "2026-11-30"],
  ["What we learned migrating to OpenTelemetry", "2026-11-28"],
  ["A field guide to feature flags", "2026-11-20"],
  ["Rate limiting with token buckets, explained", "2026-11-12"],
  ["Cache invalidation strategies for edge APIs", "2026-11-25"]
]
  .map(
    ([title, date], index) =>
      `<item><title>${title}</title><link>https://blog.example.com/posts/${index + 1}</link><pubDate>${new Date(date).toUTCString()}</pubDate><description>${title}: notes and examples.</description></item>`
  )
  .join("\n")}
</channel></rss>`;

async function main() {
  const dir = mkdtempSync(join(tmpdir(), "openblog-demo-"));
  const sources = join(dir, "sources.yaml");
  writeFileSync(
    sources,
    "sources:\n  - name: Engineering notes\n    type: feed\n    url: https://blog.example.com/feed.xml\n    weight: 2\n"
  );
  const environment = {
    OPENBLOG_OUTPUT_DIR: join(dir, "out"),
    OPENBLOG_MEMORY_DB_PATH: join(dir, "memory.db"),
    OPENBLOG_LOG_LEVEL: "fatal",
    OPENBLOG_TAXONOMY_CATEGORIES: "Engineering,AI,Operations,Web",
    OPENBLOG_TAXONOMY_TAGS: "caching,api,llm,writing,monitoring,web,tooling",
    OPENBLOG_QUALITY_MIN_WORDS: "200",
    OPENBLOG_QUALITY_MIN_EDIT_RATIO: "0.0001",
    OPENBLOG_QUALITY_MAX_ATTEMPTS: "0",
    OPENBLOG_RESEARCH_SOURCES_FILE: sources,
    OPENROUTER_MODEL: "openai/gpt-4o-mini",
    OPENBLOG_DATA_DIR: join(dir, "data")
  };
  const application = await createApplication(loadEnv(environment), {
    environment,
    llm: {
      id: "openrouter",
      async generate({ prompt }) {
        return {
          text: reply(prompt),
          model: "openai/gpt-4o-mini",
          usage: { promptTokens: 900, completionTokens: 700, totalTokens: 1600, cost: 0.0004 }
        };
      }
    },
    fetcher: {
      async fetch({ url }) {
        return {
          url,
          finalUrl: url,
          status: 200,
          contentType: "application/rss+xml",
          size: feed.length,
          body: feed
        };
      }
    },
    clock: () => NOW
  });

  // Two drafts waiting, one approved and live, one parked by the gate (a keyword it never uses).
  const ids = [];
  for (const [index, article] of ARTICLES.entries()) {
    current = article;
    const result = await application.workflow.run({
      topic: article[0],
      ...(index === 3 ? { targetKeyword: "jamstack hosting" } : { targetKeyword: article[2] }),
      audience: "backend engineers"
    });
    ids.push(result.workflowId);
    if (process.env.DEBUG_DEMO) console.error(result.status, JSON.stringify(result.violations));
  }
  await application.workflow.approve(ids[2], { approvedBy: "luca" });
  await application.research.collect();

  const server = await buildServer({
    application,
    apiKey: API_KEY,
    dashboardRoot: join(root, "apps/dashboard/dist")
  });
  await server.listen({ host: "127.0.0.1", port: 0 });
  const base = `http://127.0.0.1:${server.server.address().port}`;

  // Signed in as after the first-run screen (ADR-056).
  const access = application.access;
  const session = access.claim({ code: access.setupCode().code, password: "demo password" }).token;

  const browser = await chromium.launch();
  try {
    const shoot = async (
      name,
      hash,
      { width = 1280, height = 820, scheme = "light", wait, scrollTo } = {}
    ) => {
      const page = await browser.newPage({
        viewport: { width, height },
        deviceScaleFactor: 2,
        colorScheme: scheme
      });
      await page.context().addCookies([{ name: "openblog_session", value: session, url: base }]);
      await page.goto(`${base}/${hash}`);
      if (wait) await page.waitForSelector(wait);
      await page.waitForLoadState("networkidle");
      // The dashboard focuses <main> after each render (for screen readers); hide the ring here.
      await page.evaluate((selector) => {
        document.activeElement?.blur();
        if (selector) {
          const target =
            document.querySelector(selector)?.closest("section") ??
            document.querySelector(selector);
          if (target) window.scrollTo(0, target.getBoundingClientRect().top + window.scrollY - 16);
        }
      }, scrollTo);
      await page.screenshot({ path: join(IMG, `${name}.png`) });
      await page.close();
    };
    mkdirSync(IMG, { recursive: true });
    await shoot("dashboard-runs", "#/runs", { wait: "table", height: 440 });
    await shoot("dashboard-run", `#/runs/${ids[0]}`, {
      wait: "article",
      height: 1000,
      scrollTo: "article.preview"
    });
    await shoot("dashboard-run-dark", `#/runs/${ids[0]}`, {
      wait: "article",
      height: 1000,
      scheme: "dark",
      scrollTo: "article.preview"
    });
    await shoot("dashboard-topics", "#/topics", { wait: "text=Postgres 18", height: 900 });
    await shoot("dashboard-settings", "#/settings", {
      wait: "text=Providers and models",
      height: 900
    });
    await shoot("dashboard-phone", "#/runs", { width: 390, height: 780, wait: "main" });

    // Social preview (1280x640) composed from the run detail screenshot.
    const shot = readFileSync(join(IMG, "dashboard-run.png")).toString("base64");
    const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
    await page.setContent(`<!doctype html><html><body style="margin:0;width:1280px;height:640px;overflow:hidden;font-family:system-ui,sans-serif;background:#0f1115;color:#e8eaf0;display:grid;grid-template-columns:520px 1fr;">
      <div style="padding:72px 0 0 72px"><div style="font-size:22px;color:#3ecf8e;font-weight:700;letter-spacing:.04em">OPENBLOGAGENT</div>
      <h1 style="font-size:56px;line-height:1.05;margin:20px 0 24px;letter-spacing:-.02em">From a topic to a reviewed draft.</h1>
      <p style="font-size:24px;line-height:1.4;color:#a3a9b8;margin:0">Self-hosted AI writing pipeline with a quality gate, human approval and your own providers.</p></div>
      <div style="padding:64px 0 0 24px"><img src="data:image/png;base64,${shot}" style="width:820px;border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,.5)"></div></body></html>`);
    mkdirSync(join(root, "site/img"), { recursive: true });
    await page.screenshot({ path: join(root, "site/img/social-preview.png") });
  } finally {
    await browser.close();
    await server.close();
    await application.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
  console.log("docs-screenshots: docs/img/dashboard-*.png and site/img/social-preview.png written");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
