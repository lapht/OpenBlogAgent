/** A valid editorial profile reply for `subjects`, in English or Italian (ADR-060). */
export function profileReply(
  subjects: string[],
  options: { language?: "en" | "it"; extraKeyword?: string } = {}
): string {
  const it = options.language === "it";
  return JSON.stringify({
    subjects: subjects.map((name) => ({
      name,
      subtopics: it
        ? [`${name} per principianti`, `Attrezzatura per ${name}`, `Errori comuni di ${name}`]
        : [`${name} for beginners`, `${name} equipment`, `Common ${name} mistakes`],
      keywords: [
        ...(it
          ? [`come iniziare ${name}`, `migliore ${name}`, `${name} guida`]
          : [`how to start ${name}`, `best ${name}`, `${name} guide`]),
        ...(options.extraKeyword ? [options.extraKeyword] : [])
      ],
      questions: it
        ? [`Quanto costa ${name}?`, `Da dove si comincia con ${name}?`]
        : [`How much does ${name} cost?`, `Where do I start with ${name}?`],
      angles: it ? ["Guide pratiche", "Confronti"] : ["Practical guides", "Comparisons"]
    })),
    audience: it ? "Appassionati curiosi" : "Curious hobbyists",
    tone: it ? "Amichevole" : "Friendly",
    styleHints: []
  });
}

/** Whether a prompt is the profile agent's. */
export const isProfilePrompt = (prompt: string): boolean =>
  prompt.includes("editor-in-chief planning a blog");
