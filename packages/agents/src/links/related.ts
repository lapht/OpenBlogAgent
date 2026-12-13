import { titleTokens } from "@openblog/types";

/** An article already published on the target, as far as linking to it needs. */
export interface PublishedArticle {
  /** The run that wrote it; null for a post read from the blog (ADR-065). */
  workflowId: string | null;
  title: string;
  slug: string | null;
  category: string | null;
  tags: string[];
  /** Public address of the post. */
  url: string;
  /** Meta description or excerpt, when known. */
  summary?: string | null;
}

/** An article the writer may link to. */
export interface InternalLink {
  workflowId: string | null;
  title: string;
  url: string;
}

export interface RelatedQuery {
  topic: string;
  targetKeyword?: string;
  secondaryKeywords?: string[];
  outline?: string[];
}

/** Similarity of meaning with the article being written, one per candidate (ADR-065). */
export interface RelatedRanking {
  /** Cosine similarity per article, in the order of the articles given. */
  similarity: readonly number[];
  /** Below this an article is not related, whatever words it shares. */
  minSimilarity: number;
}

/** What the article about to be written is about: the text its candidates are compared with. */
export function relatedQueryText(query: RelatedQuery): string {
  return [
    query.topic,
    query.targetKeyword,
    ...(query.secondaryKeywords ?? []),
    ...(query.outline ?? [])
  ]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join("\n");
}

/** What a published article is about: its title and description, as stored articles are embedded. */
export function relatedArticleText(article: Pick<PublishedArticle, "title" | "summary">): string {
  return [article.title, article.summary]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join("\n");
}

/** Similarities this close are a tie, broken by shared words. */
const SIMILARITY_STEP = 0.01;

const TITLE_POINTS = 3;
const TAG_POINTS = 2;
const SLUG_POINTS = 1;
const CATEGORY_POINTS = 1;
/** A title or tag word in common is the least that makes two articles related. */
const MIN_SCORE = 2;

const shared = (query: Set<string>, tokens: Set<string>): number => {
  let count = 0;
  for (const token of tokens) {
    if (query.has(token)) count += 1;
  }
  return count;
};

/**
 * The published articles most related to what is about to be written. With a `ranking` (ADR-065)
 * an article is related when its meaning is close enough, shared words or not; the closest come
 * first and shared words break ties. Without one, word overlap alone decides (ADR-045):
 * the topic, keywords and outline against each article's title (3 points per shared word), tags
 * (2), slug (1) and category (1). Deterministic; ties keep the order given (newest first). An
 * article needs at least a title or tag word in common to be offered.
 */
export function selectRelatedArticles(
  query: RelatedQuery,
  articles: readonly PublishedArticle[],
  max: number,
  ranking?: RelatedRanking
): InternalLink[] {
  if (max <= 0) {
    return [];
  }
  const words = new Set<string>();
  for (const text of [
    query.topic,
    query.targetKeyword ?? "",
    ...(query.secondaryKeywords ?? []),
    ...(query.outline ?? [])
  ]) {
    for (const token of titleTokens(text)) words.add(token);
  }

  return articles
    .map((article, index) => {
      const titleHits = shared(words, titleTokens(article.title));
      const tagHits = shared(words, titleTokens(article.tags.join(" ")));
      const score =
        TITLE_POINTS * titleHits +
        TAG_POINTS * tagHits +
        SLUG_POINTS * shared(words, titleTokens((article.slug ?? "").replaceAll("-", " "))) +
        CATEGORY_POINTS * shared(words, titleTokens(article.category ?? ""));
      const similarity = ranking?.similarity[index];
      return {
        article,
        score,
        index,
        similarity: similarity === undefined ? 0 : Math.round(similarity / SIMILARITY_STEP),
        related: ranking
          ? similarity !== undefined && similarity >= ranking.minSimilarity
          : titleHits + tagHits > 0 && score >= MIN_SCORE
      };
    })
    .filter((entry) => entry.related)
    .sort((a, b) => b.similarity - a.similarity || b.score - a.score || a.index - b.index)
    .slice(0, max)
    .map(({ article }) => ({
      workflowId: article.workflowId,
      title: article.title,
      url: article.url
    }));
}
