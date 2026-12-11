/**
 * Model presets of the setup wizard (ADR-057): Economy, Balanced, Quality. Model names change
 * often, so each role lists candidates in order of preference and the first one OpenRouter still
 * offers is used. Prices come from OpenRouter's public model list, so estimates follow them.
 */

export type PresetId = "economy" | "balanced" | "quality";

/** Settings a preset writes: the default model and the models of the two longest steps. */
export interface PresetModels {
  OPENROUTER_MODEL: string;
  OPENBLOG_MODEL_WRITER: string;
  OPENBLOG_MODEL_EDITOR: string;
}

interface PresetDefinition {
  id: PresetId;
  label: string;
  description: string;
  candidates: { default: string[]; writer: string[]; editor: string[] };
}

export const PRESETS: readonly PresetDefinition[] = [
  {
    id: "economy",
    label: "Economy",
    description: "Small, fast models everywhere. Good drafts for a few cents.",
    candidates: {
      default: ["deepseek/deepseek-v4.1-flash", "qwen/qwen3.8-flash", "anthropic/claude-haiku-5.5"],
      writer: ["deepseek/deepseek-v4.1-flash", "anthropic/claude-haiku-5.5", "qwen/qwen3.8-flash"],
      editor: ["deepseek/deepseek-v4.1-flash", "anthropic/claude-haiku-5.5", "qwen/qwen3.8-flash"]
    }
  },
  {
    id: "balanced",
    label: "Balanced",
    description: "A strong writer and editor, small models for the rest. Recommended.",
    candidates: {
      default: ["anthropic/claude-haiku-5.5", "deepseek/deepseek-v4.1-flash", "qwen/qwen3.8-flash"],
      writer: [
        "anthropic/claude-sonnet-5.5",
        "anthropic/claude-sonnet-5",
        "google/gemini-3.8-flash"
      ],
      editor: [
        "anthropic/claude-sonnet-5.5",
        "anthropic/claude-sonnet-5",
        "google/gemini-3.8-flash"
      ]
    }
  },
  {
    id: "quality",
    label: "Quality",
    description: "The best writer available, strong models everywhere. Costs the most.",
    candidates: {
      default: [
        "anthropic/claude-sonnet-5.5",
        "anthropic/claude-sonnet-5",
        "google/gemini-4-hydrogen"
      ],
      writer: [
        "anthropic/claude-opus-5.5",
        "anthropic/claude-opus-5",
        "anthropic/claude-sonnet-5.5"
      ],
      editor: [
        "anthropic/claude-sonnet-5.5",
        "anthropic/claude-sonnet-5",
        "google/gemini-4-hydrogen"
      ]
    }
  }
];

/** USD per million tokens. */
export interface ModelPrice {
  prompt: number;
  completion: number;
}

/**
 * Tokens of one article per step (prompt, completion), measured on the real prompts for a
 * 1,300-word article (characters / 4) and rounded up for system prompts and longer languages,
 * with the share of runs that need a regeneration (writer, editor and SEO again).
 */
const STEP_TOKENS = {
  planner: { prompt: 400, completion: 300, role: "default" },
  writer: { prompt: 700, completion: 2_200, role: "writer" },
  editor: { prompt: 2_800, completion: 2_300, role: "editor" },
  seo: { prompt: 2_800, completion: 200, role: "default" },
  classification: { prompt: 2_700, completion: 50, role: "default" }
} as const;
const REGENERATION_SHARE = 0.3;

export interface PresetEstimate {
  id: PresetId;
  label: string;
  description: string;
  /** The models the preset resolves to now; null when none of a role's candidates is offered. */
  models: PresetModels | null;
  /** Estimated USD per article; null without prices. */
  costPerArticle: number | null;
}

/** USD of one article with these models and prices; null if a model has no price. */
export function estimateArticleCost(
  models: PresetModels,
  prices: Map<string, ModelPrice>
): number | null {
  const byRole = {
    default: prices.get(models.OPENROUTER_MODEL),
    writer: prices.get(models.OPENBLOG_MODEL_WRITER),
    editor: prices.get(models.OPENBLOG_MODEL_EDITOR)
  };
  let total = 0;
  for (const [step, tokens] of Object.entries(STEP_TOKENS)) {
    const price = byRole[tokens.role];
    if (!price) return null;
    const share = ["writer", "editor", "seo"].includes(step) ? 1 + REGENERATION_SHARE : 1;
    total += ((tokens.prompt * price.prompt + tokens.completion * price.completion) / 1e6) * share;
  }
  return total;
}

/** Each preset resolved against the models offered now, with its estimated cost. */
export function resolvePresets(prices: Map<string, ModelPrice> | null): PresetEstimate[] {
  return PRESETS.map((preset) => {
    const pick = (candidates: string[]) =>
      prices ? candidates.find((id) => prices.has(id)) : candidates[0];
    const chosen = {
      OPENROUTER_MODEL: pick(preset.candidates.default),
      OPENBLOG_MODEL_WRITER: pick(preset.candidates.writer),
      OPENBLOG_MODEL_EDITOR: pick(preset.candidates.editor)
    };
    const models = Object.values(chosen).every(Boolean) ? (chosen as PresetModels) : null;
    return {
      id: preset.id,
      label: preset.label,
      description: preset.description,
      models,
      costPerArticle: models && prices ? estimateArticleCost(models, prices) : null
    };
  });
}

/** Articles a month at a weekly rhythm. */
export const articlesPerMonth = (perWeek: number): number => (perWeek * 52) / 12;

const MODELS_URL = "https://openrouter.ai/api/v1/models";
const CACHE_MS = 60 * 60_000;
let cache: { at: number; prices: Map<string, ModelPrice> } | undefined;

/**
 * OpenRouter's public price list (no key needed), cached for an hour; null when it cannot be
 * read, so the wizard still offers the presets, without estimates.
 */
export async function fetchOpenRouterPrices(
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  now: () => number = Date.now
): Promise<Map<string, ModelPrice> | null> {
  if (cache && now() - cache.at < CACHE_MS) return cache.prices;
  try {
    const response = await fetchImpl(MODELS_URL, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      data?: Array<{ id?: string; pricing?: { prompt?: string; completion?: string } }>;
    };
    const prices = new Map<string, ModelPrice>();
    for (const model of body.data ?? []) {
      const prompt = Number(model.pricing?.prompt);
      const completion = Number(model.pricing?.completion);
      if (model.id && Number.isFinite(prompt) && Number.isFinite(completion)) {
        prices.set(model.id, { prompt: prompt * 1e6, completion: completion * 1e6 });
      }
    }
    cache = { at: now(), prices };
    return prices;
  } catch {
    return null;
  }
}

/** Forgets the cached price list (tests). */
export function clearPriceCache(): void {
  cache = undefined;
}
