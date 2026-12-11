import { z } from "zod";

const text = (max: number) => z.string().trim().min(1).max(max);
const list = (min: number, max: number, length: number) => z.array(text(length)).min(min).max(max);

/** One subject of the blog as the agent understands it (ADR-060). */
export const profileSubjectSchema = z.object({
  /** The subject as the user named it. */
  name: text(120),
  /** Narrower topics within the subject that articles can be about. */
  subtopics: list(3, 12, 120),
  /** Search phrases in the blog's language, used to find topics. */
  keywords: list(3, 15, 80),
  /** Questions readers of the subject ask. */
  questions: list(2, 10, 200),
  /** Ways of approaching the subject that suit the blog. */
  angles: list(2, 8, 200)
});

/** What the agent knows about the blog it writes for, built from the subjects (ADR-060). */
export const editorialProfileSchema = z.object({
  subjects: z.array(profileSubjectSchema).min(1).max(20),
  /** Who reads the blog; the configured audience when there is one. */
  audience: text(200),
  /** How the blog speaks; the configured tone when there is one. */
  tone: text(200),
  /** Hints on style, drawn from the articles already published. */
  styleHints: z.array(text(200)).max(8).default([])
});

export type ProfileSubject = z.infer<typeof profileSubjectSchema>;
export type EditorialProfile = z.infer<typeof editorialProfileSchema>;

/** Subjects as the settings hold them: one per line or comma, trimmed, without repeats. */
export function parseSubjects(value: string | undefined | null): string[] {
  const seen = new Set<string>();
  return (value ?? "")
    .split(/[\n,]/)
    .map((entry) => entry.trim())
    .filter((entry) => {
      const key = foldText(entry);
      if (!entry || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** Lower case, without accents and repeated spaces: how subjects and keywords are compared. */
export function foldText(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** The excluded subjects a text mentions (accent and case insensitive). */
export function mentionsExcluded(value: string, excluded: readonly string[]): string[] {
  const folded = foldText(value);
  return excluded.filter((subject) => {
    const term = foldText(subject);
    return term.length > 0 && folded.includes(term);
  });
}
