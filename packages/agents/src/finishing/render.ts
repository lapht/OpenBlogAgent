import { primaryLanguage } from "@openblog/types";

/**
 * Everything after this line was added by `finishArticle`, not written by the model: a revision
 * strips it before the writer sees the article again. Invisible once rendered.
 */
export const FINISH_MARKER = "<!-- openblog:finish -->";

/** What the reader is told about the verification of the article (ADR-064). */
export interface VerificationSummary {
  /** ISO date-time of the check. */
  checkedAt: string;
  /** Factual claims checked. */
  claims: number;
  /** Sources the claims were checked against. */
  sources: number;
  /** Claims corrected or removed because the sources did not support them. */
  corrected: number;
}

export interface FinishOptions {
  language: string;
  /** The run's sources, in the order of their citation numbers. */
  sources?: ReadonlyArray<{ url: string; title?: string }>;
  /** Present when the claims were checked. */
  verification?: VerificationSummary;
  /** The AI transparency note; `false` leaves it out, `text` replaces the built-in one. */
  aiNote?: false | { text?: string };
}

interface FinishTexts {
  sources: string;
  verifiedTitle: string;
  verifiedIntro: string;
  date: string;
  claims: string;
  consulted: string;
  corrected: string;
  aiNote: string;
  aiNoteVerified: string;
}

const TEXTS: Record<string, FinishTexts> = {
  en: {
    sources: "Sources",
    verifiedTitle: "How this article was verified",
    verifiedIntro:
      "Each factual claim (figures, dates, names, quotes) was checked automatically against the sources listed above; claims they did not support were corrected or removed.",
    date: "Checked on",
    claims: "Claims checked",
    consulted: "Sources consulted",
    corrected: "Claims corrected or removed",
    aiNote: "This article was written with the help of artificial intelligence.",
    aiNoteVerified:
      "This article was written with the help of artificial intelligence and checked automatically against its sources. Errors are still possible: the sources are linked so you can check them."
  },
  it: {
    sources: "Fonti",
    verifiedTitle: "Come è stato verificato questo articolo",
    verifiedIntro:
      "Ogni affermazione fattuale (cifre, date, nomi, citazioni) è stata controllata automaticamente sulle fonti elencate sopra; quelle non confermate dalle fonti sono state corrette o tolte.",
    date: "Verificato il",
    claims: "Affermazioni controllate",
    consulted: "Fonti consultate",
    corrected: "Affermazioni corrette o tolte",
    aiNote: "Questo articolo è stato scritto con l'aiuto dell'intelligenza artificiale.",
    aiNoteVerified:
      "Questo articolo è stato scritto con l'aiuto dell'intelligenza artificiale e verificato automaticamente sulle sue fonti. Restano possibili errori: le fonti sono linkate perché tu possa controllarle."
  },
  es: {
    sources: "Fuentes",
    verifiedTitle: "Cómo se verificó este artículo",
    verifiedIntro:
      "Cada afirmación factual (cifras, fechas, nombres, citas) se comprobó automáticamente con las fuentes enumeradas arriba; las que no respaldaban se corrigieron o eliminaron.",
    date: "Verificado el",
    claims: "Afirmaciones comprobadas",
    consulted: "Fuentes consultadas",
    corrected: "Afirmaciones corregidas o eliminadas",
    aiNote: "Este artículo se escribió con ayuda de inteligencia artificial.",
    aiNoteVerified:
      "Este artículo se escribió con ayuda de inteligencia artificial y se verificó automáticamente con sus fuentes. Aun así puede haber errores: las fuentes están enlazadas para que puedas comprobarlas."
  },
  fr: {
    sources: "Sources",
    verifiedTitle: "Comment cet article a été vérifié",
    verifiedIntro:
      "Chaque affirmation factuelle (chiffres, dates, noms, citations) a été vérifiée automatiquement à partir des sources listées ci-dessus ; celles qu'elles ne confirmaient pas ont été corrigées ou retirées.",
    date: "Vérifié le",
    claims: "Affirmations vérifiées",
    consulted: "Sources consultées",
    corrected: "Affirmations corrigées ou retirées",
    aiNote: "Cet article a été rédigé avec l'aide de l'intelligence artificielle.",
    aiNoteVerified:
      "Cet article a été rédigé avec l'aide de l'intelligence artificielle et vérifié automatiquement à partir de ses sources. Des erreurs restent possibles : les sources sont liées pour que vous puissiez les consulter."
  },
  de: {
    sources: "Quellen",
    verifiedTitle: "Wie dieser Artikel geprüft wurde",
    verifiedIntro:
      "Jede Tatsachenbehauptung (Zahlen, Daten, Namen, Zitate) wurde automatisch mit den oben aufgeführten Quellen abgeglichen; was die Quellen nicht stützten, wurde korrigiert oder entfernt.",
    date: "Geprüft am",
    claims: "Geprüfte Aussagen",
    consulted: "Herangezogene Quellen",
    corrected: "Korrigierte oder entfernte Aussagen",
    aiNote: "Dieser Artikel wurde mit Hilfe künstlicher Intelligenz geschrieben.",
    aiNoteVerified:
      "Dieser Artikel wurde mit Hilfe künstlicher Intelligenz geschrieben und automatisch mit seinen Quellen abgeglichen. Fehler sind dennoch möglich: Die Quellen sind verlinkt, damit Sie sie prüfen können."
  },
  pt: {
    sources: "Fontes",
    verifiedTitle: "Como este artigo foi verificado",
    verifiedIntro:
      "Cada afirmação factual (números, datas, nomes, citações) foi verificada automaticamente nas fontes listadas acima; as que elas não confirmavam foram corrigidas ou removidas.",
    date: "Verificado em",
    claims: "Afirmações verificadas",
    consulted: "Fontes consultadas",
    corrected: "Afirmações corrigidas ou removidas",
    aiNote: "Este artigo foi escrito com a ajuda de inteligência artificial.",
    aiNoteVerified:
      "Este artigo foi escrito com a ajuda de inteligência artificial e verificado automaticamente nas suas fontes. Ainda podem existir erros: as fontes estão linkadas para que você possa conferi-las."
  }
};

/** The reader-facing texts in the article's language; English when it has none. */
function textsFor(language: string): FinishTexts {
  return TEXTS[primaryLanguage(language)] ?? TEXTS.en!;
}

/** Headings a writer may have given a references section of its own, in the known languages. */
const REFERENCE_HEADINGS =
  /^##\s+(?:references|sources|fonti|riferimenti|referencias|fuentes|références|quellen|referências|fontes|bibliography|bibliografia)\s*:?\s*$/i;

/** The article without what `finishArticle` added. */
export function stripFinishing(article: string): string {
  const index = article.indexOf(FINISH_MARKER);
  return index < 0 ? article : article.slice(0, index).trimEnd();
}

/** Drops a references section the writer added at the end anyway: the generated one replaces it. */
function withoutOwnReferences(article: string): string {
  const lines = article.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (/^#{1,2}\s/.test(lines[index]!)) {
      return REFERENCE_HEADINGS.test(lines[index]!.trim())
        ? lines.slice(0, index).join("\n").trimEnd()
        : article;
    }
  }
  return article;
}

/** `[n]` citation markers outside code become links to the source: `[[n]](url)`. */
export function linkCitations(article: string, urls: readonly string[]): string {
  let fence: string | undefined;
  return article
    .split("\n")
    .map((line) => {
      const marker = /^\s*(```|~~~)/.exec(line)?.[1];
      if (marker) {
        fence = fence === undefined ? marker : fence === marker ? undefined : fence;
        return line;
      }
      if (fence !== undefined) return line;
      return line
        .split(/(`[^`]*`)/)
        .map((part, index) =>
          index % 2 === 1
            ? part
            : part.replace(/(?<!\[)\[(\d{1,2})\](?![(:\]])/g, (match, digits: string) => {
                const url = urls[Number(digits) - 1];
                return url ? `[[${digits}]](${url})` : match;
              })
        )
        .join("");
    })
    .join("\n");
}

/** The address as a short label: its host without `www.`. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

const escapeLinkText = (text: string) => text.replace(/([[\]\\])/g, "\\$1").replace(/\s+/g, " ");

/** A long date in the article's language, in UTC so it does not depend on the server's zone. */
function longDate(iso: string, language: string): string {
  try {
    return new Intl.DateTimeFormat(language, { dateStyle: "long", timeZone: "UTC" }).format(
      new Date(iso)
    );
  } catch {
    return iso.slice(0, 10);
  }
}

/**
 * The article as the reader gets it (ADR-064): citation markers linked to their sources, then a
 * numbered Sources section, the "How this article was verified" box and the AI transparency note,
 * in the article's language. Plain Markdown, so the Markdown, WordPress and Ghost publishers render
 * it alike. Idempotent: an article finished before is finished again from its body. Pure.
 */
export function finishArticle(article: string, options: FinishOptions): string {
  const texts = textsFor(options.language);
  const sources = options.sources ?? [];
  let body = stripFinishing(article);
  if (sources.length > 0) {
    body = linkCitations(
      withoutOwnReferences(body),
      sources.map((source) => source.url)
    );
  }

  const blocks: string[] = [];
  if (sources.length > 0) {
    blocks.push(
      [
        `## ${texts.sources}`,
        "",
        ...sources.map(
          (source, index) =>
            `${index + 1}. [${escapeLinkText(source.title?.trim() || hostOf(source.url))}](${source.url})`
        )
      ].join("\n")
    );
  }
  const verification = options.verification;
  if (verification) {
    blocks.push(
      [
        `> **${texts.verifiedTitle}**`,
        ">",
        `> ${texts.verifiedIntro}`,
        ">",
        `> - ${texts.date}: ${longDate(verification.checkedAt, options.language)}`,
        `> - ${texts.claims}: ${verification.claims}`,
        `> - ${texts.consulted}: ${verification.sources}`,
        `> - ${texts.corrected}: ${verification.corrected}`
      ].join("\n")
    );
  }
  if (options.aiNote !== false) {
    const custom = options.aiNote?.text?.trim();
    const note = custom || (verification ? texts.aiNoteVerified : texts.aiNote);
    blocks.push(`_${note.replace(/_/g, "\\_")}_`);
  }

  if (blocks.length === 0) return body;
  return [body, FINISH_MARKER, ...blocks].join("\n\n");
}
