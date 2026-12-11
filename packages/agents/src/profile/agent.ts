import type { TextGenerationProvider } from "@openblog/providers";
import {
  editorialProfileSchema,
  foldText,
  mentionsExcluded,
  type EditorialProfile
} from "@openblog/types";

import { buildProfilePrompt } from "../prompts/profile";
import { generateStructured, type StructuredOutputOptions } from "../structured-output";

export interface ProfileAgentInput {
  subjects: string[];
  excluded: string[];
  /** Language code of the blog, e.g. `en`, `it`. */
  language: string;
  audience?: string;
  tone?: string;
  /** Titles of the articles already published, newest first. */
  published: string[];
}

export interface ProfileAgent {
  run(input: ProfileAgentInput): Promise<EditorialProfile>;
}

/**
 * Rejects a profile that drops or renames a subject or mentions an excluded one; the message goes
 * back to the model. The owner's audience and tone, when given, replace the model's.
 */
export function checkProfile(
  profile: EditorialProfile,
  input: ProfileAgentInput
): EditorialProfile {
  const problems: string[] = [];
  const byName = new Map(profile.subjects.map((subject) => [foldText(subject.name), subject]));
  const missing = input.subjects.filter((subject) => !byName.has(foldText(subject)));
  if (missing.length > 0) {
    problems.push(`missing subjects (names must stay unchanged): ${missing.join(", ")}`);
  }
  const wanted = new Set(input.subjects.map(foldText));
  const extra = profile.subjects.filter((subject) => !wanted.has(foldText(subject.name)));
  if (extra.length > 0) {
    problems.push(`subjects not asked for: ${extra.map((subject) => subject.name).join(", ")}`);
  }
  for (const subject of profile.subjects) {
    for (const value of [
      ...subject.subtopics,
      ...subject.keywords,
      ...subject.questions,
      ...subject.angles
    ]) {
      const hits = mentionsExcluded(value, input.excluded);
      if (hits.length > 0) {
        problems.push(`"${value}" mentions the excluded subject ${hits.join(", ")}`);
      }
    }
  }
  if (problems.length > 0) {
    throw new Error(`The profile is not usable: ${problems.join("; ")}`);
  }
  return {
    ...profile,
    // In the order the owner listed them, with the owner's spelling.
    subjects: input.subjects.map((name) => ({ ...byName.get(foldText(name))!, name })),
    audience: input.audience?.trim() || profile.audience,
    tone: input.tone?.trim() || profile.tone
  };
}

/** Builds the editorial profile from the subjects (ADR-060); invalid replies are re-prompted. */
export function createProfileAgent(
  provider: TextGenerationProvider,
  options: Pick<StructuredOutputOptions, "maxAttempts"> = {}
): ProfileAgent {
  return {
    run(input) {
      return generateStructured(provider, {
        ...options,
        prompt: buildProfilePrompt(input),
        schema: editorialProfileSchema,
        label: "Profile agent",
        check: (profile) => checkProfile(profile, input)
      });
    }
  };
}
