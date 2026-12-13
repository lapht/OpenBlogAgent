import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { createSelectionAgent, overridesFor, validateArticle } from "../../packages/agents/src";
import { buildPlannerPrompt } from "../../packages/agents/src/prompts/planner";
import { buildWriterPrompt } from "../../packages/agents/src/prompts/writer";
import { chooseArticleType } from "../../packages/app/src";
import { loadPromptOverrides } from "../../packages/app/src/prompts";
import { articleBriefSchema, articleTypeWords } from "../../packages/types/src";
import { buildArticle, goodArticle } from "../fixtures/articles";

const codes = (
  article: string,
  input: Parameters<typeof validateArticle>[0] extends infer T ? Partial<T> : never
) => validateArticle({ article, language: "en", ...input }).violations.map((v) => v.code);

const steps = "## The steps\n\n1. Install the cache.\n2. Configure it.\n3. Measure the effect.";
const table =
  "## Side by side\n\n| Option | Speed |\n| --- | --- |\n| Redis | fast |\n| Memcached | fast |";

describe("article type gate rules (ADR-063)", () => {
  it("a tutorial needs a numbered list of at least three steps", () => {
    expect(codes(goodArticle, { articleType: "tutorial" })).toContain("tutorial_steps_missing");
    expect(codes(`${goodArticle}\n\n${steps}`, { articleType: "tutorial" })).not.toContain(
      "tutorial_steps_missing"
    );
    // A numbered list inside a code block is not a procedure.
    expect(
      codes(`${goodArticle}\n\n\`\`\`\n${steps}\n\`\`\``, { articleType: "tutorial" })
    ).toContain("tutorial_steps_missing");
  });

  it("a comparison needs a Markdown table", () => {
    expect(codes(goodArticle, { articleType: "comparison" })).toContain("comparison_table_missing");
    expect(codes(`${goodArticle}\n\n${table}`, { articleType: "comparison" })).not.toContain(
      "comparison_table_missing"
    );
    // Pipes without a separator row are not a table.
    expect(
      codes(`${goodArticle}\n\n| a | b |\n| c | d |`, { articleType: "comparison" })
    ).toContain("comparison_table_missing");
  });

  it("a news item states the date and links its source in the introduction", () => {
    const source = "https://news.example.com/release";
    const dated = `On 9 December 2026 the project shipped a release, as [the announcement](${source}) says.\n\n${goodArticle}`;
    expect(codes(goodArticle, { articleType: "news" })).toContain("news_intro_incomplete");
    expect(codes(dated, { articleType: "news", sources: [source] })).not.toContain(
      "news_intro_incomplete"
    );
    const undated = `The project shipped a release, as [the announcement](${source}) says.\n\n${goodArticle}`;
    const message = validateArticle({
      article: undated,
      articleType: "news",
      sources: [source]
    }).violations.find((v) => v.code === "news_intro_incomplete")!.message;
    expect(message).toContain("the date of the event");
    expect(message).not.toContain("link to the source");
  });

  it("a list article needs five numbered item headings", () => {
    const items = Array.from(
      { length: 5 },
      (_, i) => `## ${i + 1}. Item ${i + 1}\n\nWhy it matters.`
    );
    expect(codes(goodArticle, { articleType: "list" })).toContain("list_items_too_few");
    expect(codes(`${goodArticle}\n\n${items.join("\n\n")}`, { articleType: "list" })).not.toContain(
      "list_items_too_few"
    );
  });

  it("an analysis cites two sources when two were given; a guide needs five sections", () => {
    const sources = ["https://a.example.com/x", "https://b.example.com/y"];
    expect(
      codes(`${goodArticle}\n\n[one](${sources[0]})`, { articleType: "analysis", sources })
    ).toContain("analysis_sources_too_few");
    expect(
      codes(`${goodArticle}\n\n[one](${sources[0]}) and [two](${sources[1]})`, {
        articleType: "analysis",
        sources
      })
    ).not.toContain("analysis_sources_too_few");
    expect(codes(goodArticle, { articleType: "analysis", sources: [sources[0]!] })).not.toContain(
      "analysis_sources_too_few"
    );

    const fourSections = buildArticle(3, ["One part", "Two part", "Three part"]);
    expect(codes(fourSections, {})).not.toContain("too_few_h2");
    expect(codes(fourSections, { articleType: "guide" })).toContain("too_few_h2");
    expect(codes(goodArticle, { articleType: "guide" })).not.toContain("too_few_h2");
  });

  it("an article without a type gets none of the type rules", () => {
    expect(
      codes(goodArticle, {}).filter((code) =>
        /tutorial|comparison|news_|list_items|analysis/.test(code)
      )
    ).toEqual([]);
  });
});

describe("article type prompts and length", () => {
  it("the planner and the writer see the type's structure and rules; without a type nothing changes", () => {
    const plain = buildPlannerPrompt("Caching", { topic: "Caching" });
    expect(plain).not.toContain("Article type");
    expect(plain).toContain("Create 4 to 6 sections maximum.");

    const planner = buildPlannerPrompt("Caching", { topic: "Caching", articleType: "tutorial" });
    expect(planner).toContain("Article type: tutorial. Plan the sections in this order:");
    expect(planner).toContain("- Prerequisites");
    expect(planner).not.toContain("Create 4 to 6 sections maximum.");

    const writer = buildWriterPrompt("Caching", ["A", "B"], {
      brief: { topic: "Caching", articleType: "comparison" }
    });
    expect(writer).toContain("Article type: comparison.");
    expect(writer).toContain("Include a Markdown table");
    expect(buildWriterPrompt("Caching", ["A"], { brief: { topic: "Caching" } })).not.toContain(
      "Article type"
    );
  });

  it("scales the configured word range by type", () => {
    expect(articleTypeWords("news", { minWords: 1000, maxWords: 2200 })).toEqual({
      minWords: 500,
      maxWords: 1100
    });
    expect(articleTypeWords("guide", { minWords: 1000, maxWords: 2200 })).toEqual({
      minWords: 1200,
      maxWords: 2530
    });
    expect(articleTypeWords("news", { minWords: 1, maxWords: 1 })).toEqual({
      minWords: 1,
      maxWords: 1
    });
  });

  it("the brief accepts only the built-in types", () => {
    expect(articleBriefSchema.safeParse({ topic: "x", articleType: "tutorial" }).success).toBe(
      true
    );
    expect(articleBriefSchema.safeParse({ topic: "x", articleType: "recipe" }).success).toBe(false);
  });
});

describe("prompt overrides per type", () => {
  it("reads <agent>.<type>.md, and a type's override wins over the general one for that type only", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-type-prompts-"));
    try {
      fs.writeFileSync(path.join(dir, "writer.md"), "General writer for {{topic}}.");
      fs.writeFileSync(
        path.join(dir, "writer.tutorial.md"),
        "Tutorial writer for {{topic}} ({{brief.articleType}})."
      );
      const overrides = loadPromptOverrides(dir);
      expect(overrides.byType?.tutorial?.writer).toContain("Tutorial writer");
      expect(overridesFor(overrides, "tutorial").writer).toContain("Tutorial writer");
      expect(overridesFor(overrides, "news").writer).toContain("General writer");
      expect(overridesFor(overrides, undefined).writer).toContain("General writer");

      fs.writeFileSync(path.join(dir, "planner.news.md"), "No topic here.");
      expect(() => loadPromptOverrides(dir)).toThrow(/planner\.news\.md.*\{\{topic\}\}/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("automatic choice of the type", () => {
  it("follows the model's suggestions, puts news first for a timely topic, and rests a repeated type", () => {
    expect(chooseArticleType(["guide", "list"], false, [])).toEqual({
      type: "guide",
      resting: null
    });
    expect(chooseArticleType(["analysis", "news"], true, []).type).toBe("news");
    expect(chooseArticleType(["analysis", "news"], false, []).type).toBe("analysis");
    expect(chooseArticleType(["guide", "list"], false, ["guide", "guide"])).toEqual({
      type: "list",
      resting: "guide"
    });
    expect(chooseArticleType(["guide"], false, ["guide", "guide"]).type).toBe("analysis");
    expect(chooseArticleType(["guide"], false, ["guide", "list"]).type).toBe("guide");
    // No usable suggestion: the generic article, as before types existed.
    expect(chooseArticleType(["recipe"], true, []).type).toBeUndefined();
  });

  it("the selection agent keeps the suggested types it knows", async () => {
    const provider = {
      id: "fake",
      async generate() {
        return {
          text: JSON.stringify({
            judgments: [
              {
                id: 1,
                relevance: 8,
                timeliness: 5,
                value: 7,
                risk: 1,
                reason: "a",
                types: ["Tutorial", "recipe", "list"]
              },
              { id: 2, relevance: 8, timeliness: 5, value: 7, risk: 1, reason: "b" }
            ]
          }),
          model: "fake"
        };
      }
    };
    const judgments = await createSelectionAgent(provider as never).run({
      profile: {
        subjects: [],
        audience: "cooks",
        tone: "warm",
        styleHints: []
      } as never,
      language: "en",
      today: "2026-12-13",
      candidates: [
        { title: "One", source: "Feed" },
        { title: "Two", source: "Feed" }
      ]
    });
    expect(judgments.map((judgment) => judgment.types)).toEqual([["tutorial", "list"], []]);
  });
});
