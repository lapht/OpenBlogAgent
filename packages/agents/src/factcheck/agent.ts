import { z } from "zod";

import type { TextGenerationProvider } from "@openblog/providers";

import { buildClaimFixPrompt, buildFactCheckPrompt } from "../prompts/factcheck";
import type { SourceNote } from "../prompts/sources";
import { generateStructured, type StructuredOutputOptions } from "../structured-output";

/** Claims checked in one article at most; the model is asked for the most important ones first. */
export const MAX_CLAIMS = 25;

export const CLAIM_VERDICTS = ["supported", "unsupported", "contradicted"] as const;
export type ClaimVerdict = (typeof CLAIM_VERDICTS)[number];

export const factCheckReplySchema = z.object({
  claims: z
    .array(
      z.object({
        claim: z.string().trim().min(1).max(500),
        verdict: z.enum(CLAIM_VERDICTS),
        /** Number of the supporting (or contradicting) source, 1-based; null when none. */
        source: z.coerce.number().int().min(1).nullable().default(null),
        /** Words copied from that source that back the verdict; null when none. */
        excerpt: z.string().trim().max(600).nullable().default(null)
      })
    )
    .max(MAX_CLAIMS)
});

export type CheckedClaim = z.infer<typeof factCheckReplySchema>["claims"][number];

export interface FactCheckInput {
  article: string;
  /** The run's sources, numbered from 1 in this order. */
  sources: SourceNote[];
  language?: string;
}

export interface FactCheckAgent {
  /** Extracts the factual claims of the article and judges each against the sources (ADR-064). */
  verify(input: FactCheckInput): Promise<CheckedClaim[]>;
  /** The article rewritten so that the given claims are removed or stated cautiously. */
  fix(input: FactCheckInput & { claims: CheckedClaim[] }): Promise<string>;
}

/** Lower case, single spaces, plain quotes: how an excerpt is looked for in its source. */
function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”«»]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A `supported` verdict stands only when its excerpt is really in the cited source; otherwise the
 * model's word is not enough and the claim counts as unsupported. Pure.
 */
export function confirmEvidence(claims: CheckedClaim[], sources: SourceNote[]): CheckedClaim[] {
  return claims.map((claim) => {
    if (claim.verdict !== "supported") return claim;
    const source = claim.source === null ? undefined : sources[claim.source - 1];
    const excerpt = claim.excerpt ? normalize(claim.excerpt) : "";
    if (source && excerpt.length >= 3 && normalize(source.text).includes(excerpt)) return claim;
    return { ...claim, verdict: "unsupported" as const };
  });
}

export function createFactCheckAgent(
  provider: TextGenerationProvider,
  options: Pick<StructuredOutputOptions, "maxAttempts"> = {}
): FactCheckAgent {
  return {
    async verify(input) {
      const { claims } = await generateStructured(provider, {
        ...options,
        prompt: buildFactCheckPrompt(input),
        schema: factCheckReplySchema,
        label: "Fact-check agent",
        check: (value) => {
          const outOfRange = value.claims.find(
            (claim) => claim.source !== null && claim.source > input.sources.length
          );
          if (outOfRange) {
            throw new Error(
              `Source numbers go from 1 to ${input.sources.length}; "${outOfRange.claim}" names source ${outOfRange.source}`
            );
          }
          return value;
        }
      });
      return confirmEvidence(claims, input.sources);
    },
    async fix(input) {
      const { text } = await provider.generate({ prompt: buildClaimFixPrompt(input) });
      const article = text
        .trim()
        .replace(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i, "$1")
        .trim();
      if (article.length === 0) {
        throw new Error("Fact-check agent returned an empty article");
      }
      return article;
    }
  };
}
