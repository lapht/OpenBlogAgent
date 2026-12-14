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

/** Who made the cover image and under which license, as the reader is told (ADR-066). */
export interface CoverCredit {
  kind: "stock" | "generated";
  title?: string | null;
  pageUrl?: string | null;
  creator?: string | null;
  creatorUrl?: string | null;
  /** The license as it is named, e.g. `CC BY 2.0`. */
  license?: string | null;
  licenseUrl?: string | null;
  /** The site it was found on, e.g. `Openverse`, and its address. */
  site?: string | null;
  siteUrl?: string | null;
  /** The model of a generated image. */
  model?: string | null;
}

export interface FinishOptions {
  language: string;
  /** The cover image's credit line, first after the article. */
  cover?: CoverCredit;
  /** The run's sources, in the order of their citation numbers. */
  sources?: ReadonlyArray<{ url: string; title?: string }>;
  /** Present when the claims were checked. */
  verification?: VerificationSummary;
  /** The AI transparency note; `false` leaves it out, `text` replaces the built-in one. */
  aiNote?: false | { text?: string };
  /**
   * Address of the statistics pixel of this article (ADR-068): a 1×1 image with an empty alt text
   * at the very end, counted by the container's tracker. Absent: no pixel.
   */
  pixel?: string;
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
  cover: string;
  by: string;
  coverGenerated: string;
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
      "This article was written with the help of artificial intelligence and checked automatically against its sources. Errors are still possible: the sources are linked so you can check them.",
    cover: "Cover image",
    by: "by",
    coverGenerated: "Cover image generated with artificial intelligence"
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
      "Questo articolo è stato scritto con l'aiuto dell'intelligenza artificiale e verificato automaticamente sulle sue fonti. Restano possibili errori: le fonti sono linkate perché tu possa controllarle.",
    cover: "Immagine di copertina",
    by: "di",
    coverGenerated: "Immagine di copertina generata con l'intelligenza artificiale"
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
      "Este artículo se escribió con ayuda de inteligencia artificial y se verificó automáticamente con sus fuentes. Aun así puede haber errores: las fuentes están enlazadas para que puedas comprobarlas.",
    cover: "Imagen de portada",
    by: "de",
    coverGenerated: "Imagen de portada generada con inteligencia artificial"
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
      "Cet article a été rédigé avec l'aide de l'intelligence artificielle et vérifié automatiquement à partir de ses sources. Des erreurs restent possibles : les sources sont liées pour que vous puissiez les consulter.",
    cover: "Image de couverture",
    by: "par",
    coverGenerated: "Image de couverture générée par l'intelligence artificielle"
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
      "Dieser Artikel wurde mit Hilfe künstlicher Intelligenz geschrieben und automatisch mit seinen Quellen abgeglichen. Fehler sind dennoch möglich: Die Quellen sind verlinkt, damit Sie sie prüfen können.",
    cover: "Titelbild",
    by: "von",
    coverGenerated: "Titelbild mit künstlicher Intelligenz erzeugt"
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
      "Este artigo foi escrito com a ajuda de inteligência artificial e verificado automaticamente nas suas fontes. Ainda podem existir erros: as fontes estão linkadas para que você possa conferi-las.",
    cover: "Imagem de capa",
    by: "de",
    coverGenerated: "Imagem de capa gerada com inteligência artificial"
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

/** Text of the credit line: link brackets and the underscores of the italics escaped. */
const creditText = (text: string) => escapeLinkText(text).replace(/_/g, "\\_");
const link = (text: string, url?: string | null) =>
  url ? `[${creditText(text)}](${url.replace(/[()\s]/g, encodeURIComponent)})` : creditText(text);

/**
 * The credit line of the cover image, in the article's language: title, author, license and
 * site, each linked when its address is known; for a generated image, that it was generated.
 */
export function coverCredit(
  credit: CoverCredit,
  language: string,
  options: { italic?: boolean } = {}
): string {
  const texts = textsFor(language);
  const wrap = (line: string) => (options.italic === false ? `${line}.` : `_${line}._`);
  if (credit.kind === "generated") {
    return wrap(`${texts.coverGenerated}${credit.model ? ` (${creditText(credit.model)})` : ""}`);
  }
  const parts: string[] = [];
  const title = credit.title?.trim();
  let lead = title
    ? `${texts.cover}: ${link(title, credit.pageUrl)}`
    : link(texts.cover, credit.pageUrl);
  if (credit.creator?.trim())
    lead += ` ${texts.by} ${link(credit.creator.trim(), credit.creatorUrl)}`;
  parts.push(lead);
  if (credit.license) parts.push(link(credit.license, credit.licenseUrl));
  let line = parts.join(", ");
  if (credit.site) line += ` via ${link(credit.site, credit.siteUrl)}`;
  return wrap(line);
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
  if (options.cover) blocks.push(coverCredit(options.cover, options.language));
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
  if (options.pixel) blocks.push(`![](${options.pixel})`);

  if (blocks.length === 0) return body;
  return [body, FINISH_MARKER, ...blocks].join("\n\n");
}
