#!/usr/bin/env node
// Fails when docs drift from the code: every variable of the env schema must appear in
// docs/configuration.md and in .env.example, every relative Markdown link (README, docs/, package
// READMEs) and every relative link of the site (site/*.html) must resolve, every workspace has a
// README, and the ADR index at the top of docs/DECISIONS.md must list every ADR.
// `--fix` rewrites the ADR index. Needs `npm run build` first (it reads the built config package).
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const root = new URL("..", import.meta.url).pathname;
const require = createRequire(import.meta.url);
const { envSchema } = require(join(root, "packages/config/dist/index.js"));

let failures = 0;
const fail = (message) => {
  failures += 1;
  console.error(`check-docs: ${message}`);
};

const configurationDoc = readFileSync(join(root, "docs/configuration.md"), "utf8");
const envExample = readFileSync(join(root, ".env.example"), "utf8");
for (const key of Object.keys(envSchema.shape)) {
  if (!configurationDoc.includes(`\`${key}\``))
    fail(`${key} is not documented in docs/configuration.md`);
  if (!new RegExp(`^#?\\s*${key}=`, "m").test(envExample))
    fail(`${key} is missing from .env.example`);
}

function markdownFiles(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (["node_modules", "dist", "coverage", ".git", "output", "data"].includes(entry)) return [];
    if (statSync(path).isDirectory()) return markdownFiles(path);
    return path.endsWith(".md") ? [path] : [];
  });
}

const workspaces = ["apps", "packages"].flatMap((dir) =>
  readdirSync(join(root, dir)).map((name) => join(root, dir, name))
);
for (const workspace of workspaces) {
  if (!existsSync(join(workspace, "README.md")))
    fail(`${workspace.replace(root, "")} has no README.md`);
}

const linkPattern = /\[[^\]]*\]\(([^)\s]+)\)/g;
const files = [
  join(root, "README.md"),
  join(root, "examples/README.md"),
  ...markdownFiles(join(root, "docs")),
  ...workspaces.map((workspace) => join(workspace, "README.md")).filter((file) => existsSync(file))
];
for (const file of files) {
  const text = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, "");
  for (const [, target] of text.matchAll(linkPattern)) {
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    const path = resolve(dirname(file), target.split("#")[0]);
    if (!existsSync(path)) fail(`${file.replace(root, "")}: broken link ${target}`);
  }
}

// The site is assembled by .github/workflows/pages.yml from site/ plus docs/img/ (as img/).
const siteDir = join(root, "site");
for (const page of readdirSync(siteDir).filter((name) => name.endsWith(".html"))) {
  const html = readFileSync(join(siteDir, page), "utf8");
  for (const [, target] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    if (/^(https?:|mailto:|#|data:)/.test(target) || target === "./") continue;
    const path = target.split("#")[0];
    if (!existsSync(join(siteDir, path)) && !existsSync(join(root, "docs", path)))
      fail(`site/${page}: broken link ${target}`);
  }
}

// ADR index: one row per "## ADR-NNN: Title", with its status (accepted when none is written).
const decisionsPath = join(root, "docs/DECISIONS.md");
const decisions = readFileSync(decisionsPath, "utf8");
const adrs = [...decisions.matchAll(/^## (ADR-\d+): (.+)$/gm)].map((match) => {
  const body = decisions.slice(match.index).split(/\n## /)[0];
  const status = /^- Status: (.+)$/m.exec(body)?.[1] ?? "accepted";
  const anchor = `${match[1]}: ${match[2]}`
    .toLowerCase()
    .replace(/[^a-z0-9 -]/g, "")
    .replace(/ /g, "-");
  return `| [${match[1]}](#${anchor}) | ${match[2].replace(/\|/g, "\\|")} | ${status} |`;
});
const index = [
  "<!-- adr-index -->",
  "| ADR | Decision | Status |",
  "| --- | --- | --- |",
  ...adrs,
  "<!-- /adr-index -->"
].join("\n");
const indexPattern = /<!-- adr-index -->[\s\S]*?<!-- \/adr-index -->/;
if (process.argv.includes("--fix")) {
  writeFileSync(decisionsPath, decisions.replace(indexPattern, index));
  execFileSync(join(root, "node_modules/.bin/prettier"), ["--write", decisionsPath], {
    stdio: "ignore"
  });
} else {
  const current = indexPattern.exec(decisions)?.[0];
  const normalize = (text) =>
    text
      ?.replace(/ *\| */g, "|")
      .replace(/-{3,}/g, "---")
      .replace(/\n\s*\n/g, "\n");
  if (normalize(current) !== normalize(index))
    fail(
      "docs/DECISIONS.md: the ADR index is out of date (run `node scripts/check-docs.mjs --fix`)"
    );
}

if (failures > 0) process.exit(1);
console.log(
  `check-docs: ${Object.keys(envSchema.shape).length} variables and ${files.length} files OK`
);
