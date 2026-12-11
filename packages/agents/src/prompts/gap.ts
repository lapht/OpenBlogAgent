import { languageName } from "./brief";
import type { GapAgentInput } from "../gap/agent";

export const GAP_PROMPT_VERSION = "1";

/** The prompt that asks for subtopics of the profile the blog has not covered yet (ADR-061). */
export function buildGapPrompt(input: GapAgentInput): string {
  const language = `${languageName(input.language)} (${input.language})`;
  return [
    "You are the editor-in-chief of a blog looking for gaps: topics within its subjects that it has not covered yet and that readers search for.",
    `The blog is written in ${language}: write every title in ${language}.`,
    "",
    "The blog's subjects, with the subtopics and reader questions it cares about:",
    ...input.profile.subjects.flatMap((subject) => [
      `- ${subject.name}`,
      `  Subtopics: ${subject.subtopics.join("; ")}`,
      `  Questions: ${subject.questions.join("; ")}`
    ]),
    ...(input.excluded.length > 0
      ? ["", `Never propose anything about: ${input.excluded.join(", ")}`]
      : []),
    ...(input.covered.length > 0
      ? [
          "",
          "Already published or planned (do not repeat these or close variations):",
          ...input.covered.map((title) => `- ${title.replaceAll("\n", " ")}`)
        ]
      : []),
    "",
    "Output rules:",
    "- Return valid JSON only, without Markdown fences or text outside the JSON.",
    `- \`topics\`: ${input.count} proposals, spread across the subjects, each a specific article topic (not a whole subject).`,
    "- `title`: the topic as a clear article title, at most 100 characters.",
    "- `subject`: the name of the subject it belongs to, exactly as listed above.",
    "- `reason`: one sentence on what is missing and why readers need it.",
    "",
    "Return this exact JSON structure:",
    JSON.stringify(
      {
        topics: [
          {
            title: "A specific article topic",
            subject: input.profile.subjects[0]?.name ?? "Subject",
            reason: "Why it is missing."
          }
        ]
      },
      null,
      2
    )
  ].join("\n");
}
