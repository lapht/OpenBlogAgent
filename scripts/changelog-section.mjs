#!/usr/bin/env node
// Prints the CHANGELOG.md section of one version (the release notes):
//   node scripts/changelog-section.mjs 0.3.0
// Falls back to the Unreleased section for a pre-release (0.3.0-rc.1) without its own section.
// Exits 1 when neither exists, so a release never goes out with empty notes.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const version = (process.argv[2] ?? "").replace(/^v/, "");
if (!version) {
  console.error("usage: node scripts/changelog-section.mjs X.Y.Z");
  process.exit(64);
}

const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const section = (heading) => {
  const match = new RegExp(
    `^## \\[${escape(heading)}\\][^\\n]*\\n([\\s\\S]*?)(?=^## \\[|(?![\\s\\S]))`,
    "m"
  ).exec(changelog);
  return match?.[1].trim() || undefined;
};

const notes = section(version) ?? (version.includes("-") ? section("Unreleased") : undefined);
if (!notes) {
  console.error(`changelog: no section for ${version} in CHANGELOG.md`);
  process.exit(1);
}
console.log(notes);
