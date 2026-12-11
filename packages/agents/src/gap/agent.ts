import { z } from "zod";

import type { TextGenerationProvider } from "@openblog/providers";
import { foldText, mentionsExcluded, type EditorialProfile } from "@openblog/types";

import { buildGapPrompt } from "../prompts/gap";
import { generateStructured, type StructuredOutputOptions } from "../structured-output";

const text = (max: number) => z.string().trim().min(1).max(max);

export const gapTopicsSchema = z.object({
  topics: z
    .array(z.object({ title: text(120), subject: text(120), reason: text(400) }))
    .min(1)
    .max(10)
});

export type GapTopic = z.infer<typeof gapTopicsSchema>["topics"][number];

export interface GapAgentInput {
  profile: EditorialProfile;
  excluded: string[];
  language: string;
  /** Titles already published or waiting, which must not be proposed again. */
  covered: string[];
  /** How many proposals to ask for. */
  count: number;
}

export interface GapAgent {
  run(input: GapAgentInput): Promise<GapTopic[]>;
}

/** Rejects a proposal outside the subjects, about an excluded subject, or already covered. */
export function checkGapTopics(topics: GapTopic[], input: GapAgentInput): GapTopic[] {
  const subjects = new Map(
    input.profile.subjects.map((subject) => [foldText(subject.name), subject.name])
  );
  const covered = new Set(input.covered.map(foldText));
  const problems: string[] = [];
  const kept = topics.map((topic) => {
    const subject = subjects.get(foldText(topic.subject));
    if (!subject) problems.push(`"${topic.subject}" is not one of the subjects`);
    const excluded = mentionsExcluded(`${topic.title} ${topic.reason}`, input.excluded);
    if (excluded.length > 0) {
      problems.push(`"${topic.title}" mentions the excluded subject ${excluded.join(", ")}`);
    }
    if (covered.has(foldText(topic.title))) problems.push(`"${topic.title}" is already covered`);
    return { ...topic, subject: subject ?? topic.subject };
  });
  if (problems.length > 0) throw new Error(`Some proposals are not usable: ${problems.join("; ")}`);
  return kept;
}

/** Proposes uncovered subtopics of the profile (ADR-061); invalid replies are re-prompted. */
export function createGapAgent(
  provider: TextGenerationProvider,
  options: Pick<StructuredOutputOptions, "maxAttempts"> = {}
): GapAgent {
  return {
    async run(input) {
      const result = await generateStructured(provider, {
        ...options,
        prompt: buildGapPrompt(input),
        schema: gapTopicsSchema,
        label: "Gap agent",
        check: (value) => ({ topics: checkGapTopics(value.topics, input) })
      });
      return result.topics;
    }
  };
}
