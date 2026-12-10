import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { buildServer } from "../../apps/server/src/app";
import { runCli } from "../../apps/cli/src/run";
import { OPENBLOG_VERSION } from "../../packages/shared/src";

const root = path.resolve(__dirname, "../..");
const rootVersion = (
  JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { version: string }
).version;

describe("version", () => {
  it("is the monorepo version, the same in every workspace", () => {
    expect(OPENBLOG_VERSION).toBe(rootVersion);
    const output = execFileSync("node", [path.join(root, "scripts/version.mjs"), "check"], {
      encoding: "utf8"
    });
    expect(output).toContain(`at ${rootVersion}`);
  });

  it("rejects a tag that does not match the package version", () => {
    expect(() =>
      execFileSync("node", [path.join(root, "scripts/version.mjs"), "check", "v999.0.0"], {
        stdio: "pipe"
      })
    ).toThrow();
  });

  it("is what --version and GET /version report", async () => {
    const out: string[] = [];
    expect(await runCli({ argv: ["--version"], stdout: (text) => out.push(text) })).toBe(0);
    expect(await runCli({ argv: ["-v", "--json"], stdout: (text) => out.push(text) })).toBe(0);
    expect(out).toEqual([OPENBLOG_VERSION, JSON.stringify({ version: OPENBLOG_VERSION })]);

    const app = await buildServer();
    const response = await app.inject({ method: "GET", path: "/version" });
    await app.close();
    expect(response.json()).toEqual({ name: "OpenBlogAgent", version: OPENBLOG_VERSION });
  });

  it("finds the release notes of a version in CHANGELOG.md", () => {
    const notes = execFileSync(
      "node",
      [path.join(root, "scripts/changelog-section.mjs"), "0.2.0"],
      { encoding: "utf8" }
    );
    expect(notes).toContain("### Added");
    expect(notes).not.toContain("## [");
    expect(() =>
      execFileSync("node", [path.join(root, "scripts/changelog-section.mjs"), "9.9.9"], {
        stdio: "pipe"
      })
    ).toThrow();
  });
});
