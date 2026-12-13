import type { ArticleType } from "@openblog/types";

/** How one article type is planned and written (ADR-063). The gate rules are in `validateArticle`. */
export interface ArticleTypeGuide {
  /** The sections the planner should produce, in order. */
  outline: string[];
  /** Instructions for the writer; the ones the gate enforces are worded as requirements. */
  writer: string[];
  /** H2 sections required, when the type needs more than the configured minimum. */
  minH2?: number;
}

export const ARTICLE_TYPE_GUIDES: Readonly<Record<ArticleType, ArticleTypeGuide>> = {
  news: {
    outline: [
      "An introduction that says what happened, when, and who reports it",
      "Two or three sections on the details and the context",
      "A section on what it means for the readers",
      "A short section on what to watch next"
    ],
    writer: [
      "- This is a news article: lead with the fact, not with background.",
      "- The introduction must state the date of the event (with the year) and link to the source that reports it.",
      "- Report facts, keep opinions out of it, and say clearly what is not known yet."
    ]
  },
  tutorial: {
    outline: [
      "An introduction that says what the reader will achieve",
      "Prerequisites",
      "The steps, in the order the reader follows them",
      "Common problems and how to fix them",
      "Conclusion and next steps"
    ],
    writer: [
      "- This is a tutorial: the reader must be able to follow it and succeed.",
      "- Give the procedure as a numbered Markdown list (1., 2., 3., ...) with at least three steps; one action per step.",
      "- Put commands, code and settings in code blocks or inline code, exactly as the reader types them."
    ]
  },
  guide: {
    outline: [
      "An introduction that says who the guide is for",
      "What the topic is and why it matters",
      "Three or four sections that explain the main aspects",
      "Practical advice and mistakes to avoid",
      "Conclusion"
    ],
    writer: [
      "- This is an evergreen guide: explain the topic in depth, without relying on recent news.",
      "- Organise it in at least five H2 sections, each answering one question a reader has."
    ],
    minH2: 5
  },
  comparison: {
    outline: [
      "An introduction that names the options compared and for whom",
      "The criteria of the comparison",
      "One section per option",
      "A side-by-side summary",
      "Which to choose, depending on the reader's needs"
    ],
    writer: [
      "- This is a comparison: be fair to every option and say on which criteria you compare them.",
      "- Include a Markdown table that puts the options side by side on the main criteria (a header row, a separator row such as | --- | --- |, then one row per option or criterion).",
      "- End with a recommendation that depends on the reader's situation, not a single winner for everyone."
    ]
  },
  list: {
    outline: [
      "A short introduction that says what the list contains and how it was chosen",
      "The items, one section each, numbered",
      "A short conclusion"
    ],
    writer: [
      "- This is a list article: each item gets its own H2 or H3 heading that starts with its number (for example `## 1. ...`).",
      "- Give at least five items, each with a concrete explanation of why it is in the list."
    ]
  },
  analysis: {
    outline: [
      "An introduction that states the question and the thesis",
      "The context and the facts",
      "Two or three sections with the arguments and the evidence",
      "The counterarguments or the limits",
      "Conclusion: what it means and what to expect"
    ],
    writer: [
      "- This is an analysis: argue a clear thesis and support every argument with evidence.",
      "- Cite at least two different sources in the text with links, when more than one is available.",
      "- Separate facts from interpretation, and present the strongest counterargument fairly."
    ]
  }
};

/** The prompt lines that describe the type to the planner; nothing without a type. */
export function plannerTypeLines(type: ArticleType | undefined): string[] {
  if (!type) return [];
  return [
    "",
    `Article type: ${type}. Plan the sections in this order:`,
    ...ARTICLE_TYPE_GUIDES[type].outline.map((section) => `- ${section}`),
    ""
  ];
}

/** The prompt lines that describe the type to the writer; nothing without a type. */
export function writerTypeLines(type: ArticleType | undefined): string[] {
  if (!type) return [];
  return ["", `Article type: ${type}.`, ...ARTICLE_TYPE_GUIDES[type].writer];
}
