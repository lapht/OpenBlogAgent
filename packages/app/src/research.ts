import fs from "node:fs";
import path from "node:path";

import { createGapAgent, createResearchAgent } from "@openblog/agents";
import type { EnvSchema } from "@openblog/config";
import type { LlmPort, SemanticMatch } from "@openblog/graph";
import type { ILogger } from "@openblog/logger";
import {
  collectTopicCandidates,
  mergeCandidates,
  parseSourcesFile,
  ResearchError,
  scoreCandidate,
  SourcesConfigError,
  urlKey,
  type ContentFetcher,
  tokenOverlap,
  type SourceReport,
  type TopicCandidate,
  type TopicSourceConfig
} from "@openblog/research";
import {
  BacklogError,
  type CandidateEnrichment,
  type CandidateRecord,
  type CandidateStatus,
  type ManagedSourceRecord,
  type ManagedSourceStore,
  type ServerStateStore,
  type TopicBacklogStore
} from "@openblog/storage";
import {
  articleBriefSchema,
  candidateBriefSchema,
  formatBriefIssues,
  parseSubjects,
  type ArticleBrief,
  type EditorialProfile
} from "@openblog/types";

import type { AutoSources } from "./auto-sources";
import { createContentFetcherFromConfig } from "./fetcher";
import type { ProfileService } from "./profile";
import type { SemanticIndex } from "./semantic";

/** Gap analysis runs at most once in this period (ADR-061). */
export const GAP_INTERVAL_MS = 86_400_000;
const GAP_KEY = "research.gapAt";
/** Word overlap with a covered title from which a gap proposal is a repeat. */
const GAP_OVERLAP = 0.6;
/** Weight of a gap proposal: above Wikipedia's own pages, below a site's feed. */
const GAP_WEIGHT = 1.2;
/** Weight of a search query the blog already shows up for (ADR-068): proven demand. */
const DEMAND_WEIGHT = 1.4;

/** Reads and validates the sources file; throws with the file name and every problem. */
export function loadResearchSources(file: string): TopicSourceConfig[] {
  const resolved = path.resolve(file);
  let content: string;
  try {
    content = fs.readFileSync(resolved, "utf8");
  } catch (error) {
    throw new SourcesConfigError(
      `Cannot read OPENBLOG_RESEARCH_SOURCES_FILE ${resolved}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  return parseSourcesFile(content, `OPENBLOG_RESEARCH_SOURCES_FILE ${resolved}`);
}

/** A candidate of one collection and what storing it did. */
export type CollectedCandidate = CandidateRecord & {
  outcome: "created" | "refreshed" | "unchanged";
};

export interface CollectOutcome {
  sources: SourceReport[];
  /** Every candidate of this collection that is in the backlog, best score first. */
  candidates: CollectedCandidate[];
  /** Candidates that repeat an article already published or parked: not stored. */
  skipped: Array<{ title: string; url: string; coveredBy: string }>;
  counts: {
    created: number;
    refreshed: number;
    unchanged: number;
    skipped: number;
    /** Of the created or refreshed ones, how many `OPENBLOG_RESEARCH_AUTO_ACCEPT_MIN_SCORE` accepted. */
    autoAccepted: number;
  };
  /** Present when `OPENBLOG_RESEARCH_ENRICH` is on: what asking the model for angles did. */
  enrichment?: EnrichOutcome;
  /** What the automatic sources did (ADR-061); absent without subjects or with them off. */
  automatic?: {
    feedsAdded: ManagedSourceRecord[];
    feedsDropped: Array<{ url: string; reason: string }>;
    /** Topics the model proposed because too few fresh candidates were left, and what was kept. */
    gap?: { proposed: number; kept: number; skipped: Array<{ title: string; reason: string }> };
  };
}

/** What one round of enrichment did. */
export interface EnrichOutcome {
  enriched: CandidateRecord[];
  /** Candidates whose reply stayed invalid after the retries, or whose call failed. */
  failed: Array<{ id: string; title: string; error: string }>;
  /** Provider-reported cost of the round (USD) and its tokens. */
  costUsd: number;
  totalTokens: number;
  /** The round stopped before the end because `OPENBLOG_RESEARCH_MAX_COST` was reached. */
  stoppedByBudget: boolean;
}

/** The topic backlog: collect, score, store, and the human decisions on candidates. */
export interface ResearchService {
  collect(): Promise<CollectOutcome>;
  list(filter?: { status?: CandidateStatus; limit?: number }): CandidateRecord[];
  /**
   * Where topics come from: the sources file (or why it cannot be read) and the sources the agent
   * found and keeps by itself (ADR-061), active first.
   */
  sources(): {
    automatic: boolean;
    file: { path: string; sources: TopicSourceConfig[] } | { path: string; error: string } | null;
    managed: ManagedSourceRecord[];
  };
  /** By id or unique prefix; throws `BacklogError` when unknown or ambiguous. */
  get(id: string): CandidateRecord;
  /**
   * Accepts a candidate, with the brief fields (all but the topic) its run should use. With
   * `useEnrichment` the proposed keyword and angle become brief fields (explicit ones win).
   */
  accept(
    id: string,
    decision: { by: string; brief?: unknown; useEnrichment?: boolean; note?: string }
  ): CandidateRecord;
  /** Asks the model for an angle, working title, keyword and motivation. Replaces an earlier proposal. */
  enrich(id: string): Promise<CandidateRecord>;
  /** Enriches the best `new` candidates that have no proposal yet, within `OPENBLOG_RESEARCH_MAX_COST`. */
  enrichTop(limit: number): Promise<EnrichOutcome>;
  drop(id: string, decision: { by: string; reason?: string }): CandidateRecord;
  /** Records the run started from the candidate. */
  markUsed(id: string, workflowId: string): CandidateRecord;
  /** Drops a used candidate whose run the autopilot discarded, with the reason (ADR-058). */
  retire(id: string, decision: { by: string; reason: string }): CandidateRecord;
  /**
   * The brief of a run generated from a candidate now: its stored brief, then `overrides`, with
   * the candidate's title as topic and its page as source unless the brief names others. Throws
   * `BacklogError` for a used or dropped candidate (`invalid_state`) or an invalid brief.
   */
  briefForGeneration(
    id: string,
    overrides?: Record<string, unknown>
  ): { candidate: CandidateRecord; brief: ArticleBrief };
  /**
   * Search Console queries with impressions and no article (ADR-068) become candidates, each
   * grounded on a Wikipedia page, unless they repeat an article or a queued candidate. Never throws.
   */
  addSearchDemand(
    queries: Array<{ query: string; impressions: number }>
  ): Promise<{ created: CandidateRecord[]; skipped: Array<{ title: string; reason: string }> }>;
}

export interface ResearchServiceOptions {
  config: EnvSchema;
  backlog: TopicBacklogStore;
  /** Replaces the safe fetcher built from `OPENBLOG_FETCH_*` (tests). */
  fetcher?: ContentFetcher;
  /** The model, for enrichment only. Without it `enrich` is refused. */
  llm?: LlmPort;
  /** The clock for scoring and decisions (tests). */
  clock?: () => Date;
  /** Compares candidates with the stored articles by meaning too (ADR-054). */
  semantic?: SemanticIndex;
  logger?: ILogger;
  /** Told the cost of model calls made outside runs, so the scheduler's limits count them. */
  recordUsage?(kind: string, usage: { totalTokens: number; costUsd: number }): void;
  /** The editorial profile the automatic sources work from (ADR-060). */
  profile?: ProfileService;
  /** Wikipedia, discovered feeds and their grounding pages (ADR-061). */
  autoSources?: AutoSources;
  /** Where the time of the last gap analysis is kept. */
  state?: ServerStateStore;
  /** The sources the agent keeps by itself, for `sources()`. */
  managedSources?: ManagedSourceStore;
}

/** The proposal as the brief fields it stands for: the keyword and, as notes, the working title and angle. */
function briefFromEnrichment(enrichment: CandidateEnrichment): Record<string, unknown> {
  return {
    targetKeyword: enrichment.targetKeyword,
    notes: `Working title: ${enrichment.workingTitle}. Angle: ${enrichment.angle}`
  };
}

export function createResearchService(options: ResearchServiceOptions): ResearchService {
  const { config, backlog } = options;
  const clock = options.clock ?? (() => new Date());

  /** The research model, counting what its calls report. */
  function meteredLlm(llm: LlmPort) {
    const usage = { calls: 0, totalTokens: 0, costUsd: 0 };
    const meter = { usage, model: null as string | null };
    const metered: LlmPort = {
      id: llm.id,
      async generate(request) {
        const result = await llm.generate({
          ...request,
          ...(config.OPENBLOG_MODEL_RESEARCH ? { model: config.OPENBLOG_MODEL_RESEARCH } : {})
        });
        usage.calls += 1;
        usage.totalTokens += result.usage?.totalTokens ?? 0;
        usage.costUsd += result.usage?.cost ?? 0;
        meter.model = result.model;
        return result;
      }
    };
    return { metered, meter };
  }

  /** One proposal for one candidate, with the usage its calls reported. */
  async function propose(candidate: CandidateRecord): Promise<CandidateRecord> {
    if (!options.llm) {
      throw new ResearchError("llm_unavailable", "Enrichment needs a text generation provider");
    }
    const { metered, meter } = meteredLlm(options.llm);
    const { usage } = meter;
    const idea = await createResearchAgent(metered)
      .run({
        title: candidate.title,
        summary: candidate.summary ?? undefined,
        source: candidate.source,
        language: config.OPENBLOG_CONTENT_LANGUAGE
      })
      .finally(() => options.recordUsage?.("enrichment", usage));
    return backlog.setEnrichment(candidate.id, {
      ...idea,
      model: meter.model,
      generatedAt: clock().toISOString(),
      usage
    });
  }

  async function enrichRound(candidates: CandidateRecord[]): Promise<EnrichOutcome> {
    const outcome: EnrichOutcome = {
      enriched: [],
      failed: [],
      costUsd: 0,
      totalTokens: 0,
      stoppedByBudget: false
    };
    const max = config.OPENBLOG_RESEARCH_MAX_COST;
    for (const candidate of candidates) {
      if (max !== undefined && outcome.costUsd >= max) {
        outcome.stoppedByBudget = true;
        break;
      }
      try {
        const record = await propose(candidate);
        outcome.enriched.push(record);
        outcome.costUsd += record.enrichment?.usage.costUsd ?? 0;
        outcome.totalTokens += record.enrichment?.usage.totalTokens ?? 0;
      } catch (error) {
        outcome.failed.push({
          id: candidate.id,
          title: candidate.title,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
    return outcome;
  }

  /**
   * The closest stored article of each candidate by meaning, keyed by URL key. Scoring is advice:
   * when the embeddings provider fails, candidates are scored on words alone and a warning logged.
   */
  async function matchByMeaning(
    candidates: Array<{ title: string; summary?: string; url: string }>
  ) {
    if (!options.semantic) return new Map<string, SemanticMatch>();
    const items = candidates.flatMap((candidate) => {
      const key = urlKey(candidate.url);
      const text = [candidate.title, candidate.summary].filter(Boolean).join("\n");
      return key ? [{ key, text }] : [];
    });
    try {
      return await options.semantic.matchTopics(items);
    } catch (error) {
      options.logger?.warn("Semantic topic scoring skipped: embeddings unavailable", {
        error: error instanceof Error ? error.message : String(error)
      });
      return new Map<string, SemanticMatch>();
    }
  }

  /** Scores collected candidates; those repeating a covered article are returned apart. */
  async function score(
    candidates: TopicCandidate[],
    sources: TopicSourceConfig[],
    profile: EditorialProfile | undefined,
    now: Date,
    covered: ReturnType<TopicBacklogStore["listCovered"]>
  ) {
    const semanticMatches = await matchByMeaning(candidates);
    const excluded = parseSubjects(config.OPENBLOG_EXCLUDED_SUBJECTS);
    const skipped: CollectOutcome["skipped"] = [];
    const inputs = [];
    for (const candidate of candidates) {
      const settings = sources.find((source) => source.name === candidate.source);
      const subject = candidate.subject
        ? profile?.subjects.find((entry) => entry.name === candidate.subject)
        : undefined;
      const match = semanticMatches.get(urlKey(candidate.url) ?? "");
      const result = scoreCandidate(candidate, {
        now,
        covered,
        // An automatic candidate earns its subject's keywords; the excluded subjects cost points.
        include: settings?.include ?? subject?.keywords,
        exclude: settings?.exclude ?? (subject ? excluded : undefined),
        ...(match && options.semantic
          ? {
              semantic: {
                title: match.title ?? match.workflowId,
                similarity: match.score,
                threshold: options.semantic.threshold
              }
            }
          : {})
      });
      const key = urlKey(candidate.url);
      if (result.covered) {
        skipped.push({ title: candidate.title, url: candidate.url, coveredBy: result.covered.by });
      } else if (key) {
        inputs.push({
          title: candidate.title,
          url: candidate.url,
          urlKey: key,
          source: candidate.source,
          summary: candidate.summary,
          publishedAt: candidate.publishedAt,
          score: result.score,
          breakdown: result.breakdown,
          motivation: result.motivation,
          ...(candidate.subject ? { subject: candidate.subject } : {})
        });
      }
    }
    return { inputs, skipped };
  }

  /**
   * When fewer than `OPENBLOG_RESEARCH_MIN_FRESH` candidates are `new`, at most once a day, asks the
   * model for subtopics of the profile the blog has not covered, keeps those that are not close to
   * an article (words and meaning) and have a Wikipedia page to ground them, and stores them.
   */
  async function gapAnalysis(
    profile: EditorialProfile,
    excluded: string[],
    sources: TopicSourceConfig[]
  ) {
    const minFresh = config.OPENBLOG_RESEARCH_MIN_FRESH;
    if (!options.llm || !options.state || !options.autoSources || minFresh === 0) return undefined;
    const fresh = backlog.list({ status: "new", limit: 500 }).length;
    if (fresh >= minFresh) return undefined;
    const now = clock();
    const last = options.state.get<string>(GAP_KEY);
    if (last && now.getTime() - Date.parse(last) < GAP_INTERVAL_MS) return undefined;
    options.state.set(GAP_KEY, now.toISOString(), now);

    const covered = [
      ...backlog.listCovered().map((article) => article.title ?? article.topic),
      ...(["accepted", "used", "new"] as const).flatMap((status) =>
        backlog.list({ status, limit: 50 }).map((candidate) => candidate.title)
      )
    ];
    const { metered, meter } = meteredLlm(options.llm);
    let topics;
    try {
      topics = await createGapAgent(metered).run({
        profile,
        excluded,
        language: config.OPENBLOG_CONTENT_LANGUAGE,
        covered: [...new Set(covered)].slice(0, 80),
        count: Math.min(8, Math.max(3, minFresh - fresh))
      });
    } catch (error) {
      options.logger?.warn("Gap analysis failed", {
        error: error instanceof Error ? error.message : String(error)
      });
      return {
        proposed: 0,
        kept: 0,
        skipped: [{ title: "", reason: error instanceof Error ? error.message : String(error) }],
        created: []
      };
    } finally {
      options.recordUsage?.("gap", meter.usage);
    }

    const skipped: Array<{ title: string; reason: string }> = [];
    let close = new Map<string, SemanticMatch>();
    if (options.semantic) {
      try {
        close = await options.semantic.matchTopics(
          topics.map((topic) => ({ key: `gap:${topic.title}`, text: topic.title }))
        );
      } catch (error) {
        options.logger?.warn("Gap proposals compared by words only: embeddings unavailable", {
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
    const found: TopicCandidate[] = [];
    for (const topic of topics) {
      const repeated = covered.find((title) => tokenOverlap(topic.title, title) >= GAP_OVERLAP);
      if (repeated) {
        skipped.push({ title: topic.title, reason: `repeats "${repeated}"` });
        continue;
      }
      const match = close.get(`gap:${topic.title}`);
      if (match && options.semantic && match.score >= options.semantic.threshold) {
        skipped.push({
          title: topic.title,
          reason: `close in meaning to "${match.title ?? match.workflowId}"`
        });
        continue;
      }
      // A page already in the backlog is that candidate's identity: another one grounds it.
      const page = await options.autoSources.groundingPage(topic.title, (url) => {
        const key = urlKey(url);
        return !key || backlog.hasUrlKey(key) || found.some((entry) => entry.url === url);
      });
      if (!page) {
        skipped.push({ title: topic.title, reason: "no free Wikipedia page to ground it" });
        continue;
      }
      found.push({
        title: topic.title,
        url: page.url,
        summary: topic.reason,
        source: "Gap analysis",
        weight: GAP_WEIGHT,
        subject: topic.subject
      });
    }
    const scored = await score(found, sources, profile, now, backlog.listCovered());
    const stored = backlog.upsertCollected(scored.inputs, {
      now,
      autoAcceptMinScore: config.OPENBLOG_RESEARCH_AUTO_ACCEPT_MIN_SCORE
    });
    options.logger?.info("Gap analysis done", {
      proposed: topics.length,
      kept: stored.created.length
    });
    return {
      proposed: topics.length,
      kept: stored.created.length,
      skipped,
      created: stored.created
    };
  }

  async function addSearchDemand(queries: Array<{ query: string; impressions: number }>) {
    const skipped: Array<{ title: string; reason: string }> = [];
    if (!options.autoSources || queries.length === 0) return { created: [], skipped };
    const now = clock();
    const profile = (await options.profile?.ensure())?.profile;
    const covered = [
      ...backlog.listCovered().map((article) => article.title ?? article.topic),
      ...(["accepted", "used", "new"] as const).flatMap((status) =>
        backlog.list({ status, limit: 100 }).map((candidate) => candidate.title)
      )
    ];
    const found: TopicCandidate[] = [];
    const subjects = profile
      ? await options.autoSources.classify(
          profile,
          queries.map((entry) => entry.query)
        )
      : queries.map(() => null);
    for (const [index, { query, impressions }] of queries.entries()) {
      const repeated = covered.find((title) => tokenOverlap(query, title) >= GAP_OVERLAP);
      if (repeated) {
        skipped.push({ title: query, reason: `repeats "${repeated}"` });
        continue;
      }
      const page = await options.autoSources.groundingPage(query, (url) => {
        const key = urlKey(url);
        return !key || backlog.hasUrlKey(key) || found.some((entry) => entry.url === url);
      });
      if (!page) {
        skipped.push({ title: query, reason: "no free Wikipedia page to ground it" });
        continue;
      }
      found.push({
        title: query.charAt(0).toUpperCase() + query.slice(1),
        url: page.url,
        summary: `Searched on Google: the blog appeared ${impressions} times for it in the last weeks without an article on it`,
        source: "Search Console",
        weight: DEMAND_WEIGHT,
        ...(subjects[index] ? { subject: subjects[index]! } : {})
      });
    }
    if (found.length === 0) return { created: [], skipped };
    try {
      const sources = config.OPENBLOG_RESEARCH_SOURCES_FILE
        ? loadResearchSources(config.OPENBLOG_RESEARCH_SOURCES_FILE)
        : [];
      const scored = await score(found, sources, profile, now, backlog.listCovered());
      const stored = backlog.upsertCollected(scored.inputs, {
        now,
        autoAcceptMinScore: config.OPENBLOG_RESEARCH_AUTO_ACCEPT_MIN_SCORE
      });
      options.logger?.info("Search demand added", { created: stored.created.length });
      return { created: stored.created, skipped };
    } catch (error) {
      options.logger?.warn("Search demand could not be added", {
        error: error instanceof Error ? error.message : String(error)
      });
      return { created: [], skipped };
    }
  }

  return {
    addSearchDemand,

    async collect(): Promise<CollectOutcome> {
      const subjects = parseSubjects(config.OPENBLOG_SUBJECTS);
      const automatic =
        config.OPENBLOG_RESEARCH_AUTO_SOURCES && subjects.length > 0 && options.autoSources;
      if (!config.OPENBLOG_RESEARCH_SOURCES_FILE && !automatic) {
        throw new ResearchError(
          "sources_not_configured",
          "Name the blog's subjects (OPENBLOG_SUBJECTS) or set OPENBLOG_RESEARCH_SOURCES_FILE"
        );
      }
      const sources = config.OPENBLOG_RESEARCH_SOURCES_FILE
        ? loadResearchSources(config.OPENBLOG_RESEARCH_SOURCES_FILE)
        : [];
      const fetcher = options.fetcher ?? createContentFetcherFromConfig(config);
      const fromFile = await collectTopicCandidates(sources, fetcher);

      const excluded = parseSubjects(config.OPENBLOG_EXCLUDED_SUBJECTS);
      const profile = automatic ? ((await options.profile?.ensure()) ?? null) : null;
      const fromAuto =
        automatic && profile
          ? await automatic.collect(profile.profile, excluded)
          : { candidates: [], reports: [], added: [], dropped: [] };
      const collection = {
        candidates: mergeCandidates([...fromFile.candidates, ...fromAuto.candidates]),
        sources: [...fromFile.sources, ...fromAuto.reports]
      };
      if (automatic && !profile) {
        collection.sources.push({
          name: "Automatic sources",
          type: "wikipedia",
          url: "",
          status: "failed",
          count: 0,
          error: {
            code: "profile_unavailable",
            message: "The editorial profile is not built yet; it is retried at a later collection"
          },
          warnings: []
        });
      }

      const now = clock();
      const covered = backlog.listCovered();
      const scored = await score(collection.candidates, sources, profile?.profile, now, covered);
      const skipped = scored.skipped;
      const stored = backlog.upsertCollected(scored.inputs, {
        now,
        autoAcceptMinScore: config.OPENBLOG_RESEARCH_AUTO_ACCEPT_MIN_SCORE
      });
      const candidates: CollectedCandidate[] = [
        ...stored.created.map((record) => ({ ...record, outcome: "created" as const })),
        ...stored.refreshed.map((record) => ({ ...record, outcome: "refreshed" as const })),
        ...stored.unchanged.map((record) => ({ ...record, outcome: "unchanged" as const }))
      ].sort((a, b) => b.score - a.score);

      let enrichment: EnrichOutcome | undefined;
      if (config.OPENBLOG_RESEARCH_ENRICH && options.llm) {
        // Only the candidates this collection added, best first: older ones are enriched on demand.
        const fresh = stored.created
          .filter((record) => record.status === "new")
          .sort((a, b) => b.score - a.score)
          .slice(0, config.OPENBLOG_RESEARCH_ENRICH_LIMIT);
        enrichment = await enrichRound(fresh);
        for (const record of enrichment.enriched) {
          const at = candidates.findIndex((entry) => entry.id === record.id);
          if (at >= 0) candidates[at] = { ...record, outcome: candidates[at]!.outcome };
        }
      }

      let gap: Awaited<ReturnType<typeof gapAnalysis>>;
      if (automatic && profile) {
        gap = await gapAnalysis(profile.profile, excluded, sources);
        if (gap?.created) {
          stored.created.push(...gap.created);
          candidates.push(
            ...gap.created.map((record) => ({ ...record, outcome: "created" as const }))
          );
          candidates.sort((a, b) => b.score - a.score);
        }
      }

      return {
        sources: collection.sources,
        candidates,
        ...(enrichment ? { enrichment } : {}),
        ...(automatic
          ? {
              automatic: {
                feedsAdded: fromAuto.added,
                feedsDropped: fromAuto.dropped,
                ...(gap
                  ? { gap: { proposed: gap.proposed, kept: gap.kept, skipped: gap.skipped } }
                  : {})
              }
            }
          : {}),
        skipped,
        counts: {
          created: stored.created.length,
          refreshed: stored.refreshed.length,
          unchanged: stored.unchanged.length,
          skipped: skipped.length,
          autoAccepted: [...stored.created, ...stored.refreshed].filter(
            (record) => record.status === "accepted" && record.decidedBy === "auto"
          ).length
        }
      };
    },

    list: (filter) => backlog.list(filter),

    sources() {
      const path = config.OPENBLOG_RESEARCH_SOURCES_FILE;
      let file: ReturnType<ResearchService["sources"]>["file"] = null;
      if (path) {
        try {
          file = { path, sources: loadResearchSources(path) };
        } catch (error) {
          file = { path, error: error instanceof Error ? error.message : String(error) };
        }
      }
      const order = { active: 0, dropped: 1, rejected: 2 } as const;
      return {
        automatic:
          config.OPENBLOG_RESEARCH_AUTO_SOURCES &&
          parseSubjects(config.OPENBLOG_SUBJECTS).length > 0,
        file,
        managed: (options.managedSources?.list() ?? []).sort(
          (a, b) => order[a.status] - order[b.status]
        )
      };
    },
    get: (id) => backlog.get(id),

    async enrich(id) {
      return propose(backlog.get(id));
    },

    async enrichTop(limit) {
      const waiting = backlog
        .list({ status: "new", limit: 500 })
        .filter((record) => record.enrichment === null)
        .slice(0, limit);
      return enrichRound(waiting);
    },

    accept(id, decision) {
      let brief: Record<string, unknown> | undefined;
      if (decision.useEnrichment) {
        const { enrichment } = backlog.get(id);
        if (!enrichment) {
          throw new BacklogError(
            "invalid_input",
            "This candidate has no proposal yet; run enrich first"
          );
        }
        decision = {
          ...decision,
          brief: { ...briefFromEnrichment(enrichment), ...(decision.brief as object) }
        };
      }
      if (decision.brief !== undefined) {
        const parsed = candidateBriefSchema.safeParse(decision.brief);
        if (!parsed.success) {
          throw new BacklogError(
            "invalid_input",
            `Invalid brief: ${formatBriefIssues(parsed.error)}`
          );
        }
        brief = parsed.data;
      }
      return backlog.accept(id, {
        by: decision.by,
        brief,
        ...(decision.note ? { note: decision.note } : {}),
        now: clock()
      });
    },

    drop: (id, decision) => backlog.drop(id, { ...decision, now: clock() }),
    markUsed: (id, workflowId) => backlog.markUsed(id, workflowId, clock()),
    retire: (id, decision) => backlog.retire(id, { ...decision, now: clock() }),
    briefForGeneration(id, overrides = {}) {
      const candidate = backlog.get(id);
      if (candidate.status === "used" || candidate.status === "dropped") {
        throw new BacklogError(
          "invalid_state",
          candidate.status === "used"
            ? `Candidate ${candidate.id} already started run ${candidate.workflowId}`
            : "A dropped candidate must be accepted first"
        );
      }
      const brief = articleBriefSchema.safeParse({
        ...candidate.brief,
        ...overrides,
        topic: candidate.title
      });
      if (!brief.success) {
        throw new BacklogError("invalid_input", `Invalid brief: ${formatBriefIssues(brief.error)}`);
      }
      // The page the candidate was found on grounds the article unless the brief names others.
      return {
        candidate,
        brief: { ...brief.data, sources: brief.data.sources ?? [candidate.url] }
      };
    }
  };
}
