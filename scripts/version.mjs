#!/usr/bin/env node
// One version for the whole monorepo (ADR-046).
//   node scripts/version.mjs check [vX.Y.Z]  fails unless every package.json has the same version
//                                            (and, with a tag, the version of that tag)
//   node scripts/version.mjs set X.Y.Z       writes X.Y.Z to the root and every workspace
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

const manifests = [
  join(root, "package.json"),
  ...["apps", "packages"].flatMap((dir) =>
    readdirSync(join(root, dir))
      .map((name) => join(root, dir, name, "package.json"))
      .filter((path) => existsSync(path))
  )
];

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const [command, arg] = process.argv.slice(2);

if (command === "set") {
  if (!arg || !SEMVER.test(arg)) {
    console.error("usage: node scripts/version.mjs set X.Y.Z[-pre]");
    process.exit(64);
  }
  for (const path of manifests) {
    const manifest = read(path);
    manifest.version = arg;
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  // The lockfile records workspace versions too; keep it in step without touching the network.
  const lockPath = join(root, "package-lock.json");
  const lock = read(lockPath);
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (key === "" || /^(apps|packages)\/[^/]+$/.test(key)) entry.version = arg;
  }
  lock.version = arg;
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  console.log(`version: ${manifests.length} package.json files set to ${arg}`);
} else if (command === "check") {
  const expected = read(manifests[0]).version;
  let failures = 0;
  for (const path of manifests) {
    const { name, version } = read(path);
    if (version !== expected) {
      failures += 1;
      console.error(`version: ${name} is ${version}, root is ${expected}`);
    }
  }
  if (arg !== undefined && arg.replace(/^refs\/tags\//, "").replace(/^v/, "") !== expected) {
    failures += 1;
    console.error(`version: tag ${arg} does not match the package version ${expected}`);
  }
  if (failures > 0) process.exit(1);
  console.log(`version: ${manifests.length} package.json files at ${expected}`);
} else {
  console.error("usage: node scripts/version.mjs check [tag] | set X.Y.Z");
  process.exit(64);
}
