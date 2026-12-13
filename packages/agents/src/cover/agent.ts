import { z } from "zod";

import type { TextGenerationProvider } from "@openblog/providers";

import {
  buildCoverAltPrompt,
  buildCoverBriefPrompt,
  type CoverAltInput,
  type CoverBriefInput
} from "../prompts/cover";
import { generateStructured } from "../structured-output";

const altSchema = z.string().trim().min(3).max(200);

export const coverBriefSchema = z.object({
  query: z.string().trim().min(2).max(80),
  prompt: z.string().trim().min(10).max(800),
  alt: altSchema
});
export type CoverBrief = z.infer<typeof coverBriefSchema>;

export interface CoverAgent {
  /** Search words, an image prompt and the alt text of that image (ADR-066). */
  brief(input: CoverBriefInput): Promise<CoverBrief>;
  /** The alt text of a chosen stock photo, in the blog's language. */
  alt(input: CoverAltInput): Promise<string>;
}

export function createCoverAgent(provider: TextGenerationProvider): CoverAgent {
  return {
    brief: (input) =>
      generateStructured(provider, {
        prompt: buildCoverBriefPrompt(input),
        schema: coverBriefSchema,
        label: "Cover agent"
      }),
    async alt(input) {
      const { alt } = await generateStructured(provider, {
        prompt: buildCoverAltPrompt(input),
        schema: z.object({ alt: altSchema }),
        label: "Cover agent"
      });
      return alt;
    }
  };
}
