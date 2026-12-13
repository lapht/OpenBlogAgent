import { z } from "zod";

import type { TextGenerationProvider } from "@openblog/providers";
import { ARTICLE_TYPES, type ArticleType, type EditorialProfile } from "@openblog/types";

import { buildSelectionPrompt } from "../prompts/selection";
import { generateStructured, type StructuredOutputOptions } from "../structured-output";

const mark = z.coerce.number().min(0).max(10);

export const selectionJudgmentsSchema = z.object({
  judgments: z
    .array(
      z.object({
        id: z.coerce.number().int().min(1),
        relevance: mark,
        timeliness: mark,
        value: mark,
        risk: mark,
        reason: z.string().trim().min(1).max(400),
        /** Article types that suit the topic, best first (ADR-063); unknown names are left out. */
        types: z
          .array(z.string())
          .default([])
          .transform((names) =>
            [...new Set(names.map((name) => name.trim().toLowerCase()))]
              .filter((name): name is ArticleType =>
                (ARTICLE_TYPES as readonly string[]).includes(name)
              )
              .slice(0, 3)
          )
      })
    )
    .min(1)
});

export type TopicJudgment = Omit<
  z.infer<typeof selectionJudgmentsSchema>["judgments"][number],
  "id"
>;

export interface SelectionAgentInput {
  profile: EditorialProfile;
  language: string;
  /** ISO date, so timeliness has a reference. */
  today: string;
  candidates: Array<{ title: string; summary?: string; source: string; publishedAt?: string }>;
}

export interface SelectionAgent {
  /** One judgment per candidate, in the candidates' order. */
  run(input: SelectionAgentInput): Promise<TopicJudgment[]>;
}

/** Judges shortlisted topics against the profile (ADR-062); invalid replies are re-prompted. */
export function createSelectionAgent(
  provider: TextGenerationProvider,
  options: Pick<StructuredOutputOptions, "maxAttempts"> = {}
): SelectionAgent {
  return {
    async run(input) {
      const { judgments } = await generateStructured(provider, {
        ...options,
        prompt: buildSelectionPrompt(input),
        schema: selectionJudgmentsSchema,
        label: "Selection agent",
        check: (value) => {
          const ids = value.judgments.map((judgment) => judgment.id);
          const missing = input.candidates
            .map((_, index) => index + 1)
            .filter((id) => !ids.includes(id));
          if (
            missing.length > 0 ||
            new Set(ids).size !== ids.length ||
            ids.some((id) => id > input.candidates.length)
          ) {
            throw new Error(
              `Give exactly one judgment per candidate id 1 to ${input.candidates.length}${missing.length > 0 ? `; missing: ${missing.join(", ")}` : ""}`
            );
          }
          return value;
        }
      });
      return input.candidates.map((_, index) => {
        const { id: _id, ...judgment } = judgments.find((entry) => entry.id === index + 1)!;
        void _id;
        return judgment;
      });
    }
  };
}
