import { createSelectionAgent, type TopicJudgment } from "@openblog/agents";
import type { EnvSchema } from "@openblog/config";
import type { LlmPort } from "@openblog/graph";
import type { ILogger } from "@openblog/logger";
import { tokenOverlap } from "@openblog/research";
import type { CandidateJudgment, CandidateRecord, TopicBacklogStore } from "@openblog/storage";
import { articleTypeSchema, type ArticleType, type EditorialProfile } from "@openblog/types";

import type { ProfileService } from "./profile";
import type { PerformanceWeights } from "./stats";
import type { ResearchService } from "./research";
import type { SemanticIndex } from "./semantic";

/** Candidates the model judges at once (ADR-062). */
export const SHORTLIST_SIZE = 5;
/** At most this many of one subject in the shortlist, while others are available. */
const SHORTLIST_PER_SUBJECT = 2;
/** `new` candidates looked at, best score first. */
const POOL_SIZE = 30;
/** A candidate published this recently is news: it goes before evergreen topics. */
export const TIMELY_DAYS = 3;
/** Below this relevance, or from this risk, a judged candidate is dropped. */
export const MIN_RELEVANCE = 5;
export const MAX_RISK = 7;
/** A judgment is reused for this long. */
const JUDGMENT_TTL_MS = 7 * 86_400_000;
/** Word overlap with a published or queued title from which a candidate is a near-duplicate. */
export const DUPLICATE_OVERLAP = 0.5;
/** Points a subject loses per place in the rotation (0: the subject written least recently). */
const ROTATION_PENALTY = 2;
/**
 * Points per unit of a subject's performance weight above or below 1 (ADR-068): a subject read twice
 * as much as the average gains 4 points, one read half as much loses 2.
 */
export const PERFORMANCE_POINTS = 4;

/** After this many articles of one type in a row, that type rests (ADR-063). */
export const MAX_SAME_TYPE = 2;
/** Types tried after the model's suggestions, when those all rest. */
const FALLBACK_TYPES: readonly ArticleType[] = ["guide", "analysis", "list"];

const DAY_MS = 86_400_000;

export const isTimely = (candidate: Pick<CandidateRecord, "publishedAt">, now: Date): boolean =>
  candidate.publishedAt !== null &&
  now.getTime() - Date.parse(candidate.publishedAt) <= TIMELY_DAYS * DAY_MS;

/**
 * The variety rule: when the last `max` articles were all on one subject, that subject waits
 * (unless it is all there is). Pure.
 */
export function varietyFilter<T extends { subject: string | null }>(
  candidates: T[],
  recentSubjects: Array<string | null>,
  max: number
): { allowed: T[]; resting: string | null } {
  if (max <= 0 || recentSubjects.length < max) return { allowed: candidates, resting: null };
  const last = recentSubjects.slice(0, max);
  const subject = last[0];
  if (!subject || !last.every((entry) => entry === subject)) {
    return { allowed: candidates, resting: null };
  }
  const others = candidates.filter((candidate) => candidate.subject !== subject);
  return others.length > 0
    ? { allowed: others, resting: subject }
    : { allowed: candidates, resting: null };
}

/**
 * Each subject's place in the rotation: 0 for the one written least recently (never first, in the
 * profile's order), then upwards to the one just written. Unknown subjects rank last. Pure.
 */
export function rotationRanks(subjects: string[], recentSubjects: Array<string | null>) {
  const lastUse = new Map<string, number>();
  recentSubjects.forEach((subject, index) => {
    if (subject && !lastUse.has(subject)) lastUse.set(subject, index);
  });
  const order = [...subjects].sort((a, b) => {
    const left = lastUse.get(a) ?? Number.POSITIVE_INFINITY;
    const right = lastUse.get(b) ?? Number.POSITIVE_INFINITY;
    return right - left || subjects.indexOf(a) - subjects.indexOf(b);
  });
  return (subject: string | null) => {
    const rank = subject ? order.indexOf(subject) : -1;
    return rank < 0 ? subjects.length : rank;
  };
}

/**
 * The article type of a chosen topic (ADR-063): the model's suggestions in order (news first for a
 * timely topic it suits), skipping a type used for the last `MAX_SAME_TYPE` articles in a row;
 * when every suggestion rests, the first fallback type that does not. No suggestion, no type: the
 * article is the generic one. Pure.
 */
export function chooseArticleType(
  suggested: readonly string[],
  timely: boolean,
  recentTypes: Array<string | null>,
  typeWeight: (type: ArticleType) => number = () => 1
): { type: ArticleType | undefined; resting: ArticleType | null } {
  const valid = [
    ...new Set(
      suggested.flatMap((name) => {
        const parsed = articleTypeSchema.safeParse(name);
        return parsed.success ? [parsed.data] : [];
      })
    )
  ];
  if (valid.length === 0) return { type: undefined, resting: null };
  // Types that did better on this blog move up among the suggestions (ADR-068); a stable sort,
  // so without statistics the model's order stays.
  valid.sort((a, b) => typeWeight(b) - typeWeight(a));
  if (timely && valid.includes("news")) valid.unshift(...valid.splice(valid.indexOf("news"), 1));
  const last = recentTypes.slice(0, MAX_SAME_TYPE);
  const same =
    last.length === MAX_SAME_TYPE && last[0] && last.every((type) => type === last[0])
      ? last[0]
      : null;
  if (valid[0] !== same) return { type: valid[0], resting: null };
  const type = [...valid, ...FALLBACK_TYPES].find((entry) => entry !== same)!;
  return { type, resting: valid[0]! };
}

/** Up to `SHORTLIST_SIZE` by score, with at most two per subject while others are available. Pure. */
export function shortlist<T extends { subject: string | null; score: number; id: string }>(
  candidates: T[]
): T[] {
  const sorted = [...candidates].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const picked: T[] = [];
  const perSubject = new Map<string, number>();
  for (const candidate of sorted) {
    if (picked.length >= SHORTLIST_SIZE) break;
    const key = candidate.subject ?? "";
    if ((perSubject.get(key) ?? 0) >= SHORTLIST_PER_SUBJECT) continue;
    perSubject.set(key, (perSubject.get(key) ?? 0) + 1);
    picked.push(candidate);
  }
  for (const candidate of sorted) {
    if (picked.length >= SHORTLIST_SIZE) break;
    if (!picked.includes(candidate)) picked.push(candidate);
  }
  return picked;
}

export interface Judged {
  candidate: CandidateRecord;
  judgment: Pick<
    CandidateJudgment,
    "relevance" | "timeliness" | "value" | "risk" | "reason" | "types"
  > | null;
}

/**
 * The pick among judged candidates: those judged off topic or risky are rejected; news first, then
 * the judgment's total (relevance + timeliness + value − risk) minus the subject's place in the
 * rotation, then the score, then the id, so the same judgments always give the same pick. Pure.
 */
export function pickBest(
  judged: Judged[],
  now: Date,
  rank: (subject: string | null) => number,
  subjectWeight: (subject: string | null) => number = () => 1
): { chosen: Judged | undefined; rejected: Judged[] } {
  const rejected = judged.filter(
    ({ judgment }) =>
      judgment !== null && (judgment.relevance < MIN_RELEVANCE || judgment.risk >= MAX_RISK)
  );
  const eligible = judged.filter((entry) => !rejected.includes(entry));
  const merit = ({ candidate, judgment }: Judged) =>
    (judgment
      ? judgment.relevance + judgment.timeliness + judgment.value - judgment.risk
      : candidate.score / 10) -
    ROTATION_PENALTY * rank(candidate.subject) +
    PERFORMANCE_POINTS * (subjectWeight(candidate.subject) - 1);
  const sorted = [...eligible].sort(
    (a, b) =>
      Number(isTimely(b.candidate, now)) - Number(isTimely(a.candidate, now)) ||
      merit(b) - merit(a) ||
      b.candidate.score - a.candidate.score ||
      a.candidate.id.localeCompare(b.candidate.id)
  );
  return { chosen: sorted[0], rejected };
}

/** What a selection did: the pick, and the candidates dropped on the way, with reasons. */
export interface SelectionOutcome {
  chosen: CandidateRecord | undefined;
  dropped: Array<{ candidate: CandidateRecord; reason: string }>;
}

/** The autopilot's choice of the next topic (ADR-062). */
export interface TopicSelector {
  /** Picks, accepts (as `autopilot`, with the reason) and returns the next candidate, if any. */
  select(by: string): Promise<SelectionOutcome>;
}

export interface TopicSelectorOptions {
  config: EnvSchema;
  research: ResearchService;
  backlog: TopicBacklogStore;
  profile?: ProfileService;
  llm: LlmPort;
  semantic?: SemanticIndex;
  logger: ILogger;
  clock: () => Date;
  recordUsage?(kind: string, usage: { totalTokens: number; costUsd: number }): void;
  /** How subjects and types did on this blog (ADR-068); absent or null: no effect. */
  weights?(): PerformanceWeights | null;
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export function createTopicSelector(options: TopicSelectorOptions): TopicSelector {
  const { config, research, backlog, logger, clock } = options;

  /** Near-duplicates of published, parked or queued articles, by words then by meaning. */
  async function duplicates(pool: CandidateRecord[]): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    const covered = backlog.listCovered().map((article) => article.title ?? article.topic);
    const queued = [
      ...research.list({ status: "accepted", limit: 100 }),
      ...research.list({ status: "used", limit: 100 })
    ];
    for (const candidate of pool) {
      const others = [
        ...covered,
        ...queued.filter((entry) => entry.id !== candidate.id).map((entry) => entry.title)
      ];
      const close = others.find(
        (title) => tokenOverlap(candidate.title, title) >= DUPLICATE_OVERLAP
      );
      if (close) found.set(candidate.id, `near-duplicate of "${close}"`);
    }
    const semantic = options.semantic;
    if (!semantic) return found;
    const rest = pool.filter((candidate) => !found.has(candidate.id));
    const text = (candidate: CandidateRecord) =>
      [candidate.title, candidate.summary].filter(Boolean).join("\n");
    try {
      // Published and parked articles: their stored vectors.
      const matches = await semantic.matchTopics(
        rest.map((candidate) => ({ key: `select:${candidate.id}`, text: text(candidate) }))
      );
      for (const candidate of rest) {
        const match = matches.get(`select:${candidate.id}`);
        if (match && match.score >= semantic.threshold) {
          found.set(candidate.id, `close in meaning to "${match.title ?? match.workflowId}"`);
        }
      }
      // Queued topics have no article yet: compared with their titles.
      const remaining = rest.filter((candidate) => !found.has(candidate.id));
      if (queued.length > 0 && remaining.length > 0) {
        const scores = await semantic.similarities(
          remaining.map(text),
          queued.map((entry) => entry.title)
        );
        remaining.forEach((candidate, row) => {
          const values = scores[row] ?? [];
          const best = values.indexOf(Math.max(...values));
          if (
            best >= 0 &&
            values[best]! >= semantic.threshold &&
            queued[best]!.id !== candidate.id
          ) {
            found.set(candidate.id, `close in meaning to the queued "${queued[best]!.title}"`);
          }
        });
      }
    } catch (error) {
      logger.warn("Near-duplicates checked by words only: embeddings unavailable", {
        error: describe(error)
      });
    }
    return found;
  }

  /** Judgments for the shortlist: stored ones are reused, the others asked in one call. */
  async function judge(
    candidates: CandidateRecord[],
    profile: EditorialProfile
  ): Promise<{ judged: Judged[]; error?: string }> {
    const now = clock();
    const fresh = (candidate: CandidateRecord) =>
      candidate.judgment !== null &&
      now.getTime() - Date.parse(candidate.judgment.judgedAt) < JUDGMENT_TTL_MS;
    const ask = candidates.filter((candidate) => !fresh(candidate));
    const answers = new Map<string, CandidateJudgment>();
    let error: string | undefined;
    if (ask.length > 0) {
      const usage = { totalTokens: 0, costUsd: 0 };
      let model: string | null = null;
      const metered: LlmPort = {
        id: options.llm.id,
        async generate(request) {
          const result = await options.llm.generate({
            ...request,
            ...(config.OPENBLOG_MODEL_RESEARCH ? { model: config.OPENBLOG_MODEL_RESEARCH } : {})
          });
          usage.totalTokens += result.usage?.totalTokens ?? 0;
          usage.costUsd += result.usage?.cost ?? 0;
          model = result.model;
          return result;
        }
      };
      try {
        const judgments: TopicJudgment[] = await createSelectionAgent(metered).run({
          profile,
          language: config.OPENBLOG_CONTENT_LANGUAGE,
          today: now.toISOString().slice(0, 10),
          candidates: ask.map((candidate) => ({
            title: candidate.title,
            source: candidate.source,
            ...(candidate.summary ? { summary: candidate.summary } : {}),
            ...(candidate.publishedAt ? { publishedAt: candidate.publishedAt } : {})
          }))
        });
        ask.forEach((candidate, index) => {
          const judgment = { ...judgments[index]!, model, judgedAt: now.toISOString() };
          backlog.setJudgment(candidate.id, judgment);
          answers.set(candidate.id, judgment);
        });
      } catch (thrown) {
        error = describe(thrown);
        logger.warn("Topic judgment failed; the pick falls back to the score", { error });
      } finally {
        options.recordUsage?.("selection", usage);
      }
    }
    return {
      judged: candidates.map((candidate) => ({
        candidate,
        judgment: answers.get(candidate.id) ?? (fresh(candidate) ? candidate.judgment : null)
      })),
      ...(error ? { error } : {})
    };
  }

  function reasonFor(entry: Judged, extras: string[]): string {
    const { candidate, judgment } = entry;
    const parts = judgment
      ? [
          judgment.reason,
          `relevance ${judgment.relevance}, timeliness ${judgment.timeliness}, value ${judgment.value}, risk ${judgment.risk}`
        ]
      : ["picked by score: the model's judgment was unavailable"];
    return [...parts, ...extras, `score ${candidate.score}`].join("; ");
  }

  return {
    async select(by) {
      const outcome: SelectionOutcome = { chosen: undefined, dropped: [] };
      const now = clock();
      const pool = research.list({ status: "new", limit: POOL_SIZE });
      if (pool.length === 0) return outcome;

      const duplicate = await duplicates(pool);
      for (const candidate of pool) {
        const reason = duplicate.get(candidate.id);
        if (!reason) continue;
        research.drop(candidate.id, { by, reason: `Skipped by the autopilot: ${reason}` });
        outcome.dropped.push({ candidate, reason });
      }
      const unique = pool.filter((candidate) => !duplicate.has(candidate.id));
      if (unique.length === 0) return outcome;

      const recent = backlog.recentlyUsed(10).map((candidate) => candidate.subject);
      const { allowed, resting } = varietyFilter(
        unique,
        recent,
        config.OPENBLOG_SELECTION_MAX_SAME_SUBJECT
      );
      const profile = (await options.profile?.ensure())?.profile;
      const rank = rotationRanks(profile?.subjects.map((subject) => subject.name) ?? [], recent);
      const listed = shortlist(allowed);
      const { judged } = profile
        ? await judge(listed, profile)
        : { judged: listed.map((candidate) => ({ candidate, judgment: null })) };
      const weights = options.weights?.() ?? null;
      const subjectWeight = (subject: string | null) =>
        (subject && weights?.subjects[subject]?.weight) || 1;
      const typeWeight = (type: string) => weights?.types[type]?.weight ?? 1;
      const { chosen, rejected } = pickBest(judged, now, rank, subjectWeight);

      for (const entry of rejected) {
        const reason = `judged not worth writing: ${reasonFor(entry, [])}`;
        research.drop(entry.candidate.id, { by, reason: `Skipped by the autopilot: ${reason}` });
        outcome.dropped.push({ candidate: entry.candidate, reason });
      }
      if (!chosen) return outcome;

      const extras = [
        ...(isTimely(chosen.candidate, now) ? ["news, so it goes first"] : []),
        ...(resting
          ? [
              `"${resting}" rests after ${config.OPENBLOG_SELECTION_MAX_SAME_SUBJECT} articles in a row`
            ]
          : []),
        ...(chosen.candidate.subject ? [`subject "${chosen.candidate.subject}"`] : []),
        ...(subjectWeight(chosen.candidate.subject) !== 1
          ? [`its subject performs ×${subjectWeight(chosen.candidate.subject)} on this blog`]
          : [])
      ];
      // A type set by a person on the candidate stays; otherwise the judgment suggests one.
      const given = articleTypeSchema.safeParse(chosen.candidate.brief?.articleType);
      let articleType: ArticleType | undefined = given.success ? given.data : undefined;
      if (!articleType && chosen.judgment) {
        const recentTypes = backlog
          .recentlyUsed(10)
          .map((candidate) => (candidate.brief?.articleType as string | undefined) ?? null);
        const picked = chooseArticleType(
          chosen.judgment.types ?? [],
          isTimely(chosen.candidate, now),
          recentTypes,
          typeWeight
        );
        articleType = picked.type;
        if (picked.type) {
          extras.push(
            `type "${picked.type}"${picked.resting ? ` ("${picked.resting}" rests after ${MAX_SAME_TYPE} in a row)` : ""}`
          );
        }
      }
      const note = `Chosen by the autopilot: ${reasonFor(chosen, extras)}`;
      outcome.chosen = research.accept(chosen.candidate.id, {
        by,
        note,
        useEnrichment: Boolean(chosen.candidate.enrichment),
        ...(articleType ? { brief: { ...chosen.candidate.brief, articleType } } : {})
      });
      logger.info("Autopilot chose a topic", {
        candidateId: chosen.candidate.id,
        title: chosen.candidate.title,
        judged: chosen.judgment !== null
      });
      return outcome;
    }
  };
}
