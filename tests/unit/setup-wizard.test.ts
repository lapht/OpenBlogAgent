import { describe, expect, it, vi } from "vitest";

import {
  articlesPerMonth,
  clearPriceCache,
  estimateArticleCost,
  fetchOpenRouterPrices,
  PRESETS,
  resolvePresets
} from "../../packages/app/src/presets";
import { zonedClock } from "../../packages/app/src/scheduler";
import { loadEnv } from "../../packages/config/src";
import { spreadDays, wordpressEndpoint } from "../../apps/dashboard/src/views/wizard";

const prices = new Map([
  ["deepseek/deepseek-v4.1-flash", { prompt: 0.12, completion: 0.48 }],
  ["anthropic/claude-haiku-5.5", { prompt: 0.1, completion: 0.5 }],
  ["anthropic/claude-sonnet-5.5", { prompt: 2, completion: 10 }],
  ["anthropic/claude-opus-5.5", { prompt: 4, completion: 20 }]
]);

describe("model presets", () => {
  it("resolves each role to the first model still offered, cheapest preset first", () => {
    const presets = resolvePresets(prices);
    expect(presets.map((preset) => preset.id)).toEqual(["economy", "balanced", "quality"]);
    expect(presets[1]!.models).toEqual({
      OPENROUTER_MODEL: "anthropic/claude-haiku-5.5",
      OPENBLOG_MODEL_WRITER: "anthropic/claude-sonnet-5.5",
      OPENBLOG_MODEL_EDITOR: "anthropic/claude-sonnet-5.5"
    });
    const [economy, balanced, quality] = presets.map((preset) => preset.costPerArticle!);
    expect(economy).toBeLessThan(balanced!);
    expect(balanced).toBeLessThan(quality!);
    // Plausible orders of magnitude for a 1,000-1,500 word article.
    expect(economy).toBeGreaterThan(0.001);
    expect(economy).toBeLessThan(0.05);
    expect(quality).toBeLessThan(1);
  });

  it("drops a preset whose roles have no model offered, and estimates nothing without prices", () => {
    const only = new Map([["anthropic/claude-haiku-5.5", { prompt: 0.1, completion: 0.5 }]]);
    const presets = resolvePresets(only);
    expect(presets.find((preset) => preset.id === "economy")!.models).not.toBeNull();
    expect(presets.find((preset) => preset.id === "quality")!.models).toBeNull();
    const offline = resolvePresets(null);
    expect(offline.every((preset) => preset.models && preset.costPerArticle === null)).toBe(true);
    expect(offline[0]!.models!.OPENROUTER_MODEL).toBe(PRESETS[0]!.candidates.default[0]);
  });

  it("computes cost from the step profile and the prices", () => {
    const flat = new Map([["m", { prompt: 1, completion: 1 }]]);
    const cost = estimateArticleCost(
      { OPENROUTER_MODEL: "m", OPENBLOG_MODEL_WRITER: "m", OPENBLOG_MODEL_EDITOR: "m" },
      flat
    )!;
    // About 18k tokens per article with regenerations (measured on the real prompts).
    expect(cost).toBeGreaterThan(0.012);
    expect(cost).toBeLessThan(0.025);
    expect(
      estimateArticleCost(
        { OPENROUTER_MODEL: "m", OPENBLOG_MODEL_WRITER: "x", OPENBLOG_MODEL_EDITOR: "m" },
        flat
      )
    ).toBeNull();
    expect(articlesPerMonth(3)).toBe(13);
  });

  it("reads OpenRouter's price list once an hour and survives its failure", async () => {
    clearPriceCache();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            { id: "a/b", pricing: { prompt: "0.000001", completion: "0.000002" } },
            { id: "bad", pricing: { prompt: "n/a" } }
          ]
        })
      )
    );
    let now = 0;
    const first = await fetchOpenRouterPrices(fetchMock as unknown as typeof fetch, () => now);
    expect(first!.get("a/b")).toEqual({ prompt: 1, completion: 2 });
    expect(first!.has("bad")).toBe(false);
    now = 30 * 60_000;
    await fetchOpenRouterPrices(fetchMock as unknown as typeof fetch, () => now);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    clearPriceCache();
    const failing = vi.fn().mockRejectedValue(new Error("offline"));
    expect(await fetchOpenRouterPrices(failing as unknown as typeof fetch)).toBeNull();
  });
});

describe("wizard helpers", () => {
  it("spreads the publishing days over the week", () => {
    expect(spreadDays(1)).toEqual(["tue"]);
    expect(spreadDays(2)).toEqual(["tue", "thu"]);
    expect(spreadDays(3)).toEqual(["mon", "wed", "fri"]);
    expect(spreadDays(7)).toHaveLength(7);
    expect(spreadDays(9)).toHaveLength(7);
  });

  it("turns the blog address into the WordPress REST base URL", () => {
    expect(wordpressEndpoint("https://myblog.com/")).toBe("https://myblog.com/wp-json/wp/v2");
    expect(wordpressEndpoint("myblog.com")).toBe("https://myblog.com/wp-json/wp/v2");
    expect(wordpressEndpoint("https://b.com/wp-json")).toBe("https://b.com/wp-json/wp/v2");
    expect(wordpressEndpoint("https://b.com/wp-json/wp/v2")).toBe("https://b.com/wp-json/wp/v2");
  });
});

describe("schedule settings", () => {
  it("validates days, time and time zone", () => {
    const config = loadEnv({
      OPENBLOG_PUBLISH_DAYS: "Mon, wed",
      OPENBLOG_PUBLISH_TIME: "07:45",
      OPENBLOG_TIMEZONE: "Europe/Rome",
      OPENBLOG_POSTS_PER_WEEK: "2",
      OPENBLOG_MAX_COST_PER_MONTH: "12.5",
      OPENBLOG_SUBJECTS: "Bread\nCoffee"
    });
    expect(config.OPENBLOG_PUBLISH_DAYS).toEqual(["mon", "wed"]);
    expect(config.OPENBLOG_MAX_COST_PER_MONTH).toBe(12.5);
    expect(() => loadEnv({ OPENBLOG_PUBLISH_DAYS: "monday" })).toThrow();
    expect(() => loadEnv({ OPENBLOG_PUBLISH_TIME: "25:00" })).toThrow();
    expect(() => loadEnv({ OPENBLOG_TIMEZONE: "Mars/Olympus" })).toThrow();
    expect(() => loadEnv({ OPENBLOG_POSTS_PER_WEEK: "0" })).toThrow();
  });

  it("reads the local weekday, time, midnight and month start of a time zone", () => {
    // 23:30 UTC on Monday 30 November is 00:30 on Tuesday 1 December in Rome.
    const local = zonedClock(new Date("2026-11-30T23:30:00Z"), "Europe/Rome");
    expect(local.weekday).toBe("tue");
    expect(local.minutes).toBe(30);
    expect(local.startOfDay.toISOString()).toBe("2026-11-30T23:00:00.000Z");
    expect(local.startOfMonth.toISOString()).toBe("2026-11-30T23:00:00.000Z");
    const summer = zonedClock(new Date("2026-07-15T12:00:00Z"), "Europe/Rome");
    expect(summer.minutes).toBe(14 * 60);
  });
});
