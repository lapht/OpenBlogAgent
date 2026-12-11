import { languageName } from "./brief";
import type { ProfileAgentInput } from "../profile/agent";

export const PROFILE_PROMPT_VERSION = "1";

/** The prompt that turns the blog's subjects into its editorial profile (ADR-060). */
export function buildProfilePrompt(input: ProfileAgentInput): string {
  const language = `${languageName(input.language)} (${input.language})`;
  return [
    "You are the editor-in-chief planning a blog. From the subjects the owner chose, describe what the blog covers so that topics can be found and articles written for it.",
    `The blog is written in ${language}: write every field in ${language}, keywords included, as readers of that language search for them.`,
    "",
    "Subjects of the blog (keep each name exactly as written):",
    ...input.subjects.map((subject) => `- ${subject}`),
    ...(input.excluded.length > 0
      ? [
          "",
          "Subjects the blog never covers. No subtopic, keyword, question or angle may mention them:",
          ...input.excluded.map((subject) => `- ${subject}`)
        ]
      : []),
    ...(input.audience ? ["", `Audience chosen by the owner: ${input.audience}`] : []),
    ...(input.tone ? [`Tone chosen by the owner: ${input.tone}`] : []),
    ...(input.published.length > 0
      ? [
          "",
          "Articles the blog already published (titles). Use them to infer the style and to prefer subtopics not yet covered:",
          ...input.published.map((title) => `- ${title.replaceAll("\n", " ")}`)
        ]
      : []),
    "",
    "Output rules:",
    "- Return valid JSON only, without Markdown fences or text outside the JSON.",
    "- One entry in `subjects` per subject above, with its `name` unchanged.",
    "- `subtopics`: 3 to 12 narrower topics an article could be about.",
    "- `keywords`: 3 to 15 search phrases of two to five words, as people type them in a search engine.",
    "- `questions`: 2 to 10 questions readers of the subject ask.",
    "- `angles`: 2 to 8 ways the blog can approach the subject (guides, comparisons, history, news analysis...).",
    `- \`audience\`: who reads the blog, in one sentence${input.audience ? " (keep the owner's choice)" : ""}.`,
    `- \`tone\`: how the blog speaks, in a few words${input.tone ? " (keep the owner's choice)" : ""}.`,
    "- `styleHints`: up to 8 short hints on style drawn from the published articles; empty when there are none.",
    "",
    "Return this exact JSON structure:",
    JSON.stringify(
      {
        subjects: [
          {
            name: input.subjects[0] ?? "Subject",
            subtopics: ["Subtopic"],
            keywords: ["search phrase"],
            questions: ["A reader question?"],
            angles: ["An angle"]
          }
        ],
        audience: "Who reads the blog.",
        tone: "How it speaks",
        styleHints: []
      },
      null,
      2
    )
  ].join("\n");
}
