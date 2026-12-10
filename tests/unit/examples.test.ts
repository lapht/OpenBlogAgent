import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import { parseCommand } from "../../apps/cli/src/args";
import { loadResearchSources } from "../../packages/app/src/research";
import { validateStoredSettings } from "../../packages/config/src";

const examples = path.resolve(__dirname, "../../examples");
const file = (name: string) => path.join(examples, name);

describe("examples/", () => {
  it("brief.yaml is a valid brief for generate", () => {
    const command = parseCommand(["generate", "--brief", file("brief.yaml")]);
    expect(command).toMatchObject({
      name: "generate",
      brief: {
        topic: "Cache invalidation strategies for HTTP APIs",
        targetKeyword: "cache invalidation",
        minWords: 900,
        maxWords: 1400,
        sources: ["https://www.rfc-editor.org/rfc/rfc9111"]
      }
    });
  });

  it("research-sources.yaml is a valid sources file", () => {
    const sources = loadResearchSources(file("research-sources.yaml"));
    expect(sources.map((source) => [source.name, source.type])).toEqual([
      ["Engineering blog", "feed"],
      ["Product docs", "sitemap"]
    ]);
  });

  it("settings.yaml is a valid stored settings version", () => {
    const parsed = parseYaml(fs.readFileSync(file("settings.yaml"), "utf8")) as Record<
      string,
      unknown
    >;
    // As `config import` reads it: numbers and booleans become strings.
    const settings = Object.fromEntries(
      Object.entries(parsed).map(([key, value]) => [key, String(value)])
    );
    expect(() => validateStoredSettings(settings)).not.toThrow();
    expect(Object.keys(settings)).toContain("OPENBLOG_PUBLICATION_POLICY");
  });

  it("docker-compose.override.yml overrides existing services", () => {
    const override = parseYaml(fs.readFileSync(file("docker-compose.override.yml"), "utf8")) as {
      services: Record<string, unknown>;
    };
    const base = parseYaml(
      fs.readFileSync(path.resolve(examples, "../docker/docker-compose.yml"), "utf8")
    ) as { services: Record<string, unknown> };
    for (const name of Object.keys(override.services)) {
      expect(Object.keys(base.services)).toContain(name);
    }
  });

  it("every file is listed in examples/README.md", () => {
    const readme = fs.readFileSync(file("README.md"), "utf8");
    for (const name of fs.readdirSync(examples).filter((entry) => entry !== "README.md")) {
      expect(readme).toContain(`(${name})`);
    }
  });
});
