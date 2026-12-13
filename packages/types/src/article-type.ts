import { z } from "zod";

/** The built-in article types (ADR-063). */
export const ARTICLE_TYPES = [
  "news",
  "tutorial",
  "guide",
  "comparison",
  "list",
  "analysis"
] as const;

export const articleTypeSchema = z.enum(ARTICLE_TYPES);

export type ArticleType = z.infer<typeof articleTypeSchema>;

/** What a type is for, as the selection prompt and the dashboard describe it. */
export const ARTICLE_TYPE_DESCRIPTIONS: Readonly<Record<ArticleType, string>> = {
  news: "a fresh fact or announcement, what happened and why it matters",
  tutorial: "how to do one concrete thing, step by step",
  guide: "an evergreen overview that explains a topic in depth",
  comparison: "two or more options side by side, to help choose",
  list: "a numbered selection of items (tools, ideas, mistakes, tips)",
  analysis: "an argued reading of a trend, a choice or a debate, backed by sources"
};

/**
 * How each type scales the configured word range when the brief names none (ADR-063): a news item
 * is half as long as the usual article, a guide a little longer. With the default 1000-2200 range a
 * news item gets 500-1100 words.
 */
export const ARTICLE_TYPE_LENGTH: Readonly<Record<ArticleType, { min: number; max: number }>> = {
  news: { min: 0.5, max: 0.5 },
  tutorial: { min: 0.9, max: 1 },
  guide: { min: 1.2, max: 1.15 },
  comparison: { min: 0.9, max: 0.9 },
  list: { min: 0.8, max: 0.8 },
  analysis: { min: 1, max: 1 }
};

/** The word range of a type, from the configured one. */
export function articleTypeWords(
  type: ArticleType,
  range: { minWords: number; maxWords: number }
): { minWords: number; maxWords: number } {
  const scale = ARTICLE_TYPE_LENGTH[type];
  const minWords = Math.max(1, Math.round(range.minWords * scale.min));
  return { minWords, maxWords: Math.max(minWords, Math.round(range.maxWords * scale.max)) };
}
