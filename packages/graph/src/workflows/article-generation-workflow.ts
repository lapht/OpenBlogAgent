import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import {
  createClassificationAgent,
  createEditorAgent,
  createEditorialReviewAgent,
  createFactCheckAgent,
  createPlannerAgent,
  createSeoAgent,
  createWriterAgent,
  type ArticleValidationRules,
  DEFAULT_ARTICLE_RULES,
  type EditorialReview,
  coverCredit,
  type CoverCredit,
  finishArticle,
  formatViolations,
  overridesFor,
  plannerOutlineSchema,
  type PromptOverrides,
  relatedArticleText,
  relatedQueryText,
  type RelatedRanking,
  selectRelatedArticles,
  type SeoOutput,
  seoOutputSchema,
  type SourceNote,
  stripFinishing,
  validateArticle
} from "@openblog/agents";
import { withLogContext, withScope, type ILogger } from "@openblog/logger";
import type { PublishArticle, PublishResult } from "@openblog/publishers";
import {
  articleTypeWords,
  type ArticleType,
  articleBriefSchema,
  articleBriefShape,
  checkBriefWordRange,
  type ArticleBrief,
  type ResolvedArticleBrief
} from "@openblog/types";
import { z } from "zod";

import type {
  CoverImagePort,
  CoverImageRecord,
  LlmPort,
  MemoryPort,
  NotifierPort,
  PublishPort,
  RunNotification,
  SemanticIndexPort,
  SourceReaderPort,
  StoredWorkflowStep,
  TaxonomyPort
} from "../ports";
import { semanticArticleText } from "../ports";
import {
  addUsage,
  currentUsage,
  emptyUsage,
  type LlmUsage,
  currentModels,
  currentPromptHashes,
  recordExternalCost,
  trackUsage,
  type UsageBudget,
  usageSince,
  withUsageTracking
} from "../usage";

export const ARTICLE_GENERATION_WORKFLOW_NAME = "article-generation-workflow" as const;

const publishResultSchema = z.object({
  success: z.boolean(),
  publisherId: z.string(),
  publisherName: z.string(),
  outputPath: z.string().optional(),
  metadata: z.record(z.unknown()).optional(),
  error: z
    .object({
      code: z.string(),
      message: z.string(),
      details: z.record(z.unknown()).optional()
    })
    .optional()
});

/**
 * What a caller provides: the article brief plus run options. Every other field of the workflow
 * state is produced by a step. The entry points (CLI, API) reject unknown brief fields with
 * `articleBriefSchema`; here they are ignored, as they always were.
 */
export const articleWorkflowInputSchema = z
  .object({
    ...articleBriefShape,
    /** Generate even if the topic, slug or title was already published. Recorded on the run. */
    force: z.boolean().optional(),
    /**
     * Kept for the publishing calendar (ADR-067): when the checks pass nothing is sent; the article
     * waits for `approve`, whatever the policy. Recorded on the run, so a resume or revision keeps it.
     */
    hold: z.boolean().optional()
  })
  .superRefine(checkBriefWordRange);

export type ArticleWorkflowInput = z.infer<typeof articleWorkflowInputSchema>;

/** A rule the article broke; mirrors `ArticleViolation` so stored steps can be validated. */
const violationSchema = z.object({
  code: z.string(),
  severity: z.enum(["error", "warning"]),
  message: z.string()
});

export type QualityViolation = z.infer<typeof violationSchema>;

/** What a new article collides with. */
const duplicateSchema = z.object({
  matchedOn: z.enum(["topic", "slug", "title", "remote", "semantic"]),
  /** The stored run it duplicates; absent for a remote post. */
  workflowId: z.string().optional(),
  /** Id or URL of the remote post (or file) it collides with. */
  remote: z.string().optional(),
  /** Cosine similarity of a `semantic` match. */
  score: z.number().optional()
});

export type DuplicateInfo = z.infer<typeof duplicateSchema>;

/** The text of one source page as stored with the `sources` step, so a resumed run does not fetch again (step `read_sources`). */
const sourceDocumentSchema = z.object({
  url: z.string(),
  finalUrl: z.string(),
  title: z.string().optional(),
  text: z.string(),
  truncated: z.boolean()
});

/** A source page that was skipped because `OPENBLOG_SOURCES_ALLOW_PARTIAL` is on. */
const skippedSourceSchema = z.object({ url: z.string(), code: z.string(), message: z.string() });

export type SourceDocumentState = z.infer<typeof sourceDocumentSchema>;

/** A source page the run was asked to read could not be used. `code` says why. */
export class SourceError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SourceError";
    this.code = code;
  }
}

/** An article of the same site the writer may link to, as stored with the `find_links` step. */
const internalLinkSchema = z.object({
  /** Null for a live post read from the blog (ADR-065). */
  workflowId: z.string().nullable(),
  title: z.string(),
  url: z.string()
});

/** The cover image of a run, as stored with the `cover_image` step (ADR-066). */
const coverImageSchema: z.ZodType<CoverImageRecord, z.ZodTypeDef, unknown> = z.object({
  kind: z.enum(["stock", "generated"]),
  source: z.string(),
  file: z.string().nullable(),
  url: z.string().nullable(),
  contentType: z.string().nullable(),
  alt: z.string(),
  title: z.string().nullable(),
  pageUrl: z.string().nullable(),
  creator: z.string().nullable(),
  creatorUrl: z.string().nullable(),
  license: z.string().nullable(),
  licenseLabel: z.string().nullable(),
  licenseUrl: z.string().nullable(),
  site: z.string().nullable(),
  siteUrl: z.string().nullable(),
  model: z.string().nullable(),
  query: z.string().nullable(),
  prompt: z.string().nullable(),
  relevance: z.number().nullable(),
  costUsd: z.number()
});

/** What the reader is told about a cover image. */
function creditOf(cover: CoverImageRecord): CoverCredit {
  return {
    kind: cover.kind,
    title: cover.title,
    pageUrl: cover.pageUrl,
    creator: cover.creator,
    creatorUrl: cover.creatorUrl,
    license: cover.licenseLabel,
    licenseUrl: cover.licenseUrl,
    site: cover.site,
    siteUrl: cover.siteUrl,
    model: cover.model
  };
}

/** The cover as a publisher takes it: the kept file, or the address it must be shown from. */
function publishCover(cover: CoverImageRecord | null | undefined, language: string) {
  if (!cover || (!cover.file && !cover.url)) return undefined;
  return {
    ...(cover.file ? { file: cover.file } : { url: cover.url! }),
    contentType: cover.contentType ?? "image/jpeg",
    alt: cover.alt,
    caption: coverCredit(creditOf(cover), language, { italic: false })
  };
}

const nonEmptyTextSchema = z.string().trim().min(1);
const classificationSchema = z.object({
  category: nonEmptyTextSchema,
  tags: z.array(z.string())
});

/** An editorial review as stored with a step and returned with the run. */
const reviewSchema = z.object({
  scores: z.object({
    seo: z.number(),
    readability: z.number(),
    structure: z.number(),
    completeness: z.number(),
    repetition: z.number()
  }),
  overall: z.number(),
  rationale: z.string()
});

/** One claim of the verification report, as stored with the `fact_check` step (ADR-064). */
const checkedClaimSchema = z.object({
  claim: z.string(),
  verdict: z.enum(["supported", "unsupported", "contradicted"]),
  /** 1-based number of the source; null when none backs or contradicts it. */
  source: z.number().nullable(),
  url: z.string().nullable(),
  excerpt: z.string().nullable()
});

/** The verification report of a run (ADR-064). */
const verificationSchema = z.object({
  checkedAt: z.string(),
  /** Claims the first check found in the article as written. */
  checked: z.number(),
  /** Sources the claims were checked against. */
  sources: z.number(),
  /** The claims of the final article with their verdicts. */
  claims: z.array(checkedClaimSchema),
  /** Claims of the first check the sources did not back, which the fix rewrote or removed. */
  corrected: z.array(checkedClaimSchema)
});

export type VerificationReport = z.infer<typeof verificationSchema>;

/** `needs_review`: the quality gate rejected the article; it is stored and nothing was published. */
export type WorkflowRunStatus =
  "published" | "awaiting_approval" | "needs_review" | "failed" | "duplicate";

/** The run states a reviewer can act on with `reject` or `revise`. */
const REVIEWABLE_STATUSES = ["needs_review", "awaiting_approval"];

/**
 * When an article goes live:
 * - `draft` (default): sent to the target as a draft once the gate passes; live only after `approve`.
 * - `publish_after_approval`: nothing is sent until `approve`.
 * - `publish_if_gate_passes`: published live as soon as the gate passes (risky; explicit opt-in).
 */
export type PublicationPolicy = "draft" | "publish_after_approval" | "publish_if_gate_passes";

export interface WorkflowFailure {
  step: string;
  code: string;
  message: string;
}

/** Thrown when a workflow step fails; carries the step so the run can be recorded as failed there. */
export class WorkflowStepError extends Error {
  readonly step: string;
  readonly code: string;

  constructor(step: string, cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    super(`${step} step failed: ${message}`, { cause });
    this.name = "WorkflowStepError";
    this.step = step;
    this.code = errorCode(cause);
  }
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code.length > 0) {
    return code;
  }
  return error instanceof Error && error.name !== "Error" ? error.name : "step_failed";
}

interface ArticleWorkflowOutput {
  /** Id of the stored run (what `approve` takes); absent without a memory store. */
  workflowId?: string;
  article: string;
  category: string;
  editedText: string;
  seoOutput: SeoOutput;
  tags: string[];
  topic: string;
  /** The brief the run followed, with the word range it was held to. */
  brief: ResolvedArticleBrief;
  /** The editorial review, when it is enabled and the article passed the gate. */
  review?: EditorialReview;
}

/** The publisher confirmed the publication. */
export interface PublishedWorkflowResult extends ArticleWorkflowOutput {
  status: "published";
  failure?: undefined;
  publishResult: PublishResult;
}

/** Every step ran but the publisher did not confirm; the generated article is still returned. */
export interface FailedWorkflowResult extends ArticleWorkflowOutput {
  status: "failed";
  failure: WorkflowFailure;
  publishResult?: PublishResult;
}

/** The article passed the gate; under the active policy it waits for `approve` before going live. */
export interface AwaitingApprovalWorkflowResult extends ArticleWorkflowOutput {
  status: "awaiting_approval";
  failure?: undefined;
  /** The draft the target accepted; absent under `publish_after_approval`. */
  publishResult?: PublishResult;
}

/** The quality gate rejected the article after the allowed regenerations; nothing was published. */
export interface NeedsReviewWorkflowResult extends ArticleWorkflowOutput {
  status: "needs_review";
  failure: WorkflowFailure;
  violations: QualityViolation[];
  publishResult?: undefined;
}

/** The duplicate policy stopped the run before anything was published. */
export interface DuplicateWorkflowResult {
  status: "duplicate";
  workflowId?: string;
  topic: string;
  brief: ResolvedArticleBrief;
  failure: WorkflowFailure;
  duplicateOf: DuplicateInfo;
  publishResult?: undefined;
}

export type ArticleWorkflowResult =
  | PublishedWorkflowResult
  | AwaitingApprovalWorkflowResult
  | NeedsReviewWorkflowResult
  | DuplicateWorkflowResult
  | FailedWorkflowResult;

export type ApprovalErrorCode =
  | "memory_unavailable"
  | "not_found"
  | "already_published"
  | "already_rejected"
  | "gate_not_passed"
  | "not_publishable";

/** Thrown when an article cannot be approved; nothing is published or changed. */
export class ApprovalError extends Error {
  readonly code: ApprovalErrorCode;

  constructor(code: ApprovalErrorCode, message: string) {
    super(message);
    this.name = "ApprovalError";
    this.code = code;
  }
}

export interface ApprovalInput {
  /** Who approves (the CLI user); recorded with the time. */
  approvedBy: string;
  /** Required to approve an article that did not pass the quality gate; recorded. */
  overrideReason?: string;
  /** The publishing calendar's slot (ISO 8601) the post belongs to (ADR-067). */
  publishAt?: string;
  /** The slot is ahead: a target that schedules natively keeps the post scheduled until then. */
  schedule?: boolean;
}

export interface ApprovalResult {
  status: "published" | "failed";
  workflowId: string;
  title: string;
  slug: string;
  publishResult: PublishResult;
  failure?: WorkflowFailure;
}

export type ReviewErrorCode =
  | "memory_unavailable"
  | "not_found"
  | "already_published"
  | "already_rejected"
  | "already_discarded"
  | "invalid_state"
  | "invalid_input";

/** Thrown when an article cannot be rejected or revised; nothing is executed or changed. */
export class ReviewError extends Error {
  readonly code: ReviewErrorCode;

  constructor(code: ReviewErrorCode, message: string) {
    super(message);
    this.name = "ReviewError";
    this.code = code;
  }
}

export interface RejectInput {
  /** Who rejects (the CLI user); recorded with the time. */
  rejectedBy: string;
  reason: string;
}

export interface RejectResult {
  status: "rejected";
  workflowId: string;
}

export interface DiscardInput {
  /** Who gives up on the run (the autopilot); recorded with the time. */
  discardedBy: string;
  reason: string;
}

/** The run states the autopilot can give up on (ADR-058). */
const DISCARDABLE_STATUSES = ["needs_review", "failed", "interrupted", "awaiting_approval"];

export interface ReviseInput {
  /** Who asks for the revision; recorded with the time. */
  revisedBy: string;
  /** What to change; sent to the writer next to the previous version. */
  feedback: string;
}

/** A run that is registered (it has an id and is stored as `started`) but has not executed yet. */
export interface PendingRun {
  /** Absent without a memory store. */
  workflowId?: string;
  /** Executes the run. Call it once. */
  execute(): Promise<ArticleWorkflowResult>;
}

export interface ArticleGenerationWorkflow {
  readonly name: typeof ARTICLE_GENERATION_WORKFLOW_NAME;
  run(input: ArticleWorkflowInput): Promise<ArticleWorkflowResult>;
  /** Registers a run and returns it unexecuted, so a caller can hand out its id and run it later. */
  begin(input: ArticleWorkflowInput): Promise<PendingRun>;
  /** Continues a run that did not publish, reusing the stored output of its completed steps. */
  /** Publishes a stored article live. Refuses articles that failed the gate without an override reason. */
  approve(workflowId: string, input: ApprovalInput): Promise<ApprovalResult>;
  /** Closes a `needs_review` or `awaiting_approval` run as `rejected` (terminal), keeping the reason. */
  reject(workflowId: string, input: RejectInput): Promise<RejectResult>;
  /**
   * Sends a `needs_review` or `awaiting_approval` run back to the writer with the reviewer's
   * feedback. The outline is kept; writer, editor, SEO, quality, review, classification and publisher
   * run again under the usual policy. The check is done before this returns, the run in `execute`.
   */
  revise(workflowId: string, input: ReviseInput): Promise<PendingRun>;
  /**
   * Closes a run that did not publish as `discarded` (terminal), keeping the reason (ADR-058). Its
   * stored article can no longer be approved and the run can no longer be resumed.
   */
  discard(
    workflowId: string,
    input: DiscardInput
  ): Promise<{ status: "discarded"; workflowId: string }>;
  resume(workflowId: string, options?: { force?: boolean }): Promise<ArticleWorkflowResult>;
}

export type WorkflowResumeErrorCode =
  | "memory_unavailable"
  | "not_found"
  | "already_published"
  | "already_rejected"
  | "already_discarded";

/** Thrown when a run cannot be resumed; nothing is executed or changed. */
export class WorkflowResumeError extends Error {
  readonly code: WorkflowResumeErrorCode;

  constructor(code: WorkflowResumeErrorCode, message: string) {
    super(message);
    this.name = "WorkflowResumeError";
    this.code = code;
  }
}

export type AgentModelKey = "planner" | "writer" | "editor" | "seo" | "classification" | "review";

export interface CreateArticleGenerationWorkflowOptions {
  logger: ILogger;
  /** The stored settings version these options came from, recorded on each new run (ADR-048). */
  settingsVersion?: number | null;
  llm: LlmPort;
  /**
   * Model per agent, sent as `GenerateRequest.model`. An agent without an entry uses the provider's
   * own model. Usage and the budget stay shared by the whole run.
   */
  models?: Partial<Record<AgentModelKey, string>>;
  publisher: PublishPort;
  taxonomy?: TaxonomyPort;
  memory?: MemoryPort;
  /** Category used when the classifier has none to choose from. Defaults to "General". */
  defaultCategory?: string;
  /** Maximum number of tags the classifier may return. Defaults to 5. */
  maxTags?: number;
  /** Language of the articles when the brief names none (OPENBLOG_CONTENT_LANGUAGE). Defaults to `en`. */
  contentLanguage?: string;
  /** Audience and tone of every article whose brief names none (OPENBLOG_AUDIENCE, OPENBLOG_TONE). */
  briefDefaults?: { audience?: string; tone?: string };
  /** Generate duplicates without `force` on every run (OPENBLOG_ALLOW_DUPLICATES). */
  allowDuplicates?: boolean;
  /** Semantic duplicate detection (ADR-054). Unset: only exact checks, no embedding calls. */
  semantic?: SemanticIndexPort;
  /** When articles go live. Defaults to `draft`: never live without `approve`. */
  publicationPolicy?: PublicationPolicy;
  /**
   * Claim check of grounded runs (ADR-064): every factual claim is checked against the sources,
   * unsupported ones are rewritten or removed, and any left fails the gate. Off unless enabled.
   */
  factCheck?: { enabled: boolean };
  /**
   * What is added below every article for the reader (ADR-064): the numbered sources and the
   * verification box always, when there are some; the AI transparency note unless `aiNote` is false.
   * Without this option nothing is added but the sources.
   */
  finishing?: {
    aiNote: false | { text?: string };
    /** The statistics pixel's address for a run (ADR-068); absent or undefined: no pixel. */
    pixel?: (workflowId: string) => string | undefined;
  };
  /** Optional LLM second opinion on articles that passed the deterministic gate. Off by default. */
  review?: {
    enabled?: boolean;
    /** Minimum overall score (0 to 10); lower scores park the article as `needs_review`. Defaults to 7. */
    minScore?: number;
  };
  /**
   * Operator-written instructions per agent (`OPENBLOG_PROMPTS_DIR`), already validated; an agent
   * without one keeps its built-in prompt. The output contracts stay in code either way.
   */
  prompts?: PromptOverrides;
  /**
   * Reads the pages of a brief's `sources`. Without it a run that asks for sources fails at the
   * `sources` step; runs without sources never need it.
   */
  sources?: {
    reader: SourceReaderPort;
    /** Skip a page that cannot be read instead of failing the run. Defaults to false. */
    allowPartial?: boolean;
    /** Characters kept per page. Defaults to 6000. */
    maxCharsPerSource?: number;
    /** Characters shared by all pages of a run. Defaults to 15000. */
    maxCharsTotal?: number;
  };
  /**
   * Links to related articles that are already live. Off unless `max` is above 0 and the memory
   * store can list published articles.
   */
  internalLinks?: {
    /** Most links offered to the writer. 0 turns the feature off. */
    max: number;
    /** Only articles published through this publisher are offered (the target the new one goes to). */
    publisherId?: string;
    /** Address of the target site (`https://blog.example.com`); links to it that were not offered are invalid. */
    siteOrigin?: string;
    /**
     * With a semantic index, articles less similar in meaning than this are not offered
     * (ADR-065). Default 0.5.
     */
    minSimilarity?: number;
  };
  /** Finds a cover image for each article that passed the checks (ADR-066). Unset: no covers. */
  coverImage?: CoverImagePort;
  /** Told when a run ends in a state that needs a person (the notifier decides which events it sends). */
  notifier?: NotifierPort;
  /** Per-run token and cost limits; a run that exceeds them stops with `budget_exceeded`. */
  budget?: UsageBudget;
  quality?: {
    /** Overrides of the default validation thresholds. */
    rules?: Partial<ArticleValidationRules>;
    /** Regenerations allowed after a failed check before parking the run. Defaults to 2. */
    maxAttempts?: number;
  };
}

/** Fields of steps that have not run yet are `undefined`. */
function optional<T>() {
  return Annotation<T | undefined>({
    default: () => undefined,
    reducer: (_, update) => update
  });
}

const graphState = Annotation.Root({
  topic: Annotation<string>(),
  /** The brief with its word range settled; the same for every node and attempt of a run. */
  brief: optional<ResolvedArticleBrief>(),
  workflowId: optional<string>(),
  /** Text read from the brief's source pages; absent when the brief has none. */
  sources: optional<SourceDocumentState[]>(),
  skippedSources: optional<Array<z.infer<typeof skippedSourceSchema>>>(),
  /** Articles of the same site the writer may link to; absent when internal linking is off. */
  internalLinks: optional<z.infer<typeof internalLinkSchema>[]>(),
  outline: optional<string[]>(),
  article: optional<string>(),
  editedText: optional<string>(),
  seoOutput: optional<SeoOutput>(),
  category: optional<string>(),
  tags: optional<string[]>(),
  publishResult: optional<PublishResult>(),
  /** Quality gate: regenerations done so far, the latest verdict and the feedback for the writer. */
  regenerations: Annotation<number>({ default: () => 0, reducer: (_, update) => update }),
  qualityPassed: optional<boolean>(),
  qualityViolations: optional<QualityViolation[]>(),
  qualityFeedback: optional<string>(),
  /** A revision: what the reviewer asked to change, and the version they read. */
  reviewerFeedback: optional<string>(),
  previousArticle: optional<string>(),
  /** A revision whose earlier version is at the target under this slug: not a duplicate of itself. */
  ownSlug: optional<string>(),
  force: Annotation<boolean>({ default: () => false, reducer: (_, update) => update }),
  /** The article waits for the calendar's `approve` (ADR-067): the publisher is not called. */
  hold: Annotation<boolean>({ default: () => false, reducer: (_, update) => update }),
  duplicate: optional<DuplicateInfo>(),
  llmUsage: optional<LlmUsage>(),
  review: optional<EditorialReview>(),
  /** The claim check of a grounded run (ADR-064). */
  verification: optional<VerificationReport>(),
  /** The cover image (ADR-066); null when none fitted. */
  cover: optional<CoverImageRecord | null>(),
  /** The article as the reader gets it: citations linked, sources, verification box, AI note. */
  finishedText: optional<string>(),
  /** Steps restored from a previous run; their nodes are skipped. */
  completedSteps: optional<string[]>()
});

export type ArticleWorkflowState = typeof graphState.State;
/** What a node returns or a stored step restores: plain values (the graph also accepts overwrite markers, which we never produce). */
type ArticleWorkflowUpdate = Partial<ArticleWorkflowState>;

/** Older runs stored only calls and tokens, so every other field defaults to 0. */
const usageSchema = z.object({
  calls: z.number().default(0),
  promptTokens: z.number().default(0),
  completionTokens: z.number().default(0),
  totalTokens: z.number().default(0),
  costUsd: z.number().default(0)
});

/** Shape of what each step stores, used to restore state when a run is resumed. */
const stepOutputSchemas: Record<string, z.ZodType<ArticleWorkflowUpdate, z.ZodTypeDef, unknown>> = {
  read_sources: z.object({
    sources: z.array(sourceDocumentSchema),
    skippedSources: z.array(skippedSourceSchema).optional()
  }),
  planner: z.object({ outline: plannerOutlineSchema }),
  find_links: z.object({ internalLinks: z.array(internalLinkSchema) }),
  writer: z.object({ article: nonEmptyTextSchema }),
  editor: z.object({ editedText: nonEmptyTextSchema }),
  fact_check: z.object({ editedText: nonEmptyTextSchema, verification: verificationSchema }),
  seo: z.object({ seoOutput: seoOutputSchema }),
  duplicate_check: z.object({ duplicate: duplicateSchema.optional() }),
  quality: z.object({
    qualityPassed: z.boolean(),
    qualityViolations: z.array(violationSchema),
    llmUsage: usageSchema.optional()
  }),
  editorial_review: z.object({
    review: reviewSchema,
    qualityPassed: z.boolean().optional(),
    qualityViolations: z.array(violationSchema).optional()
  }),
  classification: classificationSchema,
  cover_image: z.object({ cover: coverImageSchema.nullable() }),
  finish: z.object({ finishedText: nonEmptyTextSchema }),
  publisher: z.object({ publishResult: publishResultSchema })
};

/** State rebuilt from the latest successful execution of each stored step. */
function restoreState(steps: StoredWorkflowStep[]): ArticleWorkflowUpdate {
  const latest = new Map<string, StoredWorkflowStep>();
  for (const stored of steps) {
    if (stored.status === "succeeded") {
      latest.set(stored.step, stored);
    }
  }

  const restored: ArticleWorkflowUpdate = {};
  const completedSteps: string[] = [];
  for (const [name, stored] of latest) {
    const schema = stepOutputSchemas[name];
    if (!schema) {
      continue;
    }
    const output = schema.parse(stored.output);
    // A publish the publisher rejected is stored as an output but is not a completed step.
    if (output.publishResult && !output.publishResult.success) {
      continue;
    }
    // A collision is checked again on resume (the other article may be gone, or the run forced).
    if (output.duplicate) {
      continue;
    }
    // A rejected article is checked again on resume (the rules may have changed).
    if (output.qualityPassed === false) {
      continue;
    }
    Object.assign(restored, output);
    completedSteps.push(name);
  }

  return { ...restored, completedSteps };
}

/** The brief a run was started with; runs stored before briefs existed have only their topic. */
function storedBrief(stored: { topic: string; metadata?: Record<string, unknown> }): ArticleBrief {
  const parsed = articleBriefSchema.safeParse(stored.metadata?.brief);
  return parsed.success ? parsed.data : { topic: stored.topic };
}

/** Reads a field a previous step must have produced; a miss is a wiring bug, not user input. */
function required<T>(value: T | undefined, field: string): T {
  if (value === undefined) {
    throw new Error(`Workflow state is missing "${field}"`);
  }
  return value;
}

/** The article as the checks see it: the edited text once the editor has run. */
function currentArticle(state: ArticleWorkflowState): string {
  return state.editedText ?? required(state.article, "article");
}

/** The article as it is published and stored: finished for the reader once `finish` has run. */
function publishedArticle(state: ArticleWorkflowState): string {
  return state.finishedText ?? currentArticle(state);
}

/** Executions of each step in the run in progress, so log lines can say which attempt they belong to. */
const attemptCounter = new AsyncLocalStorage<Map<string, number>>();

/** Runs `fn` as one run: every log line inside carries its `workflowId`. */
function inRun<T>(workflowId: string, previousSteps: StoredWorkflowStep[], fn: () => T): T {
  const attempts = new Map<string, number>();
  for (const stored of previousSteps) {
    attempts.set(stored.step, Math.max(attempts.get(stored.step) ?? 0, stored.attempt));
  }
  return withLogContext({ workflowId }, () => attemptCounter.run(attempts, fn));
}

interface StepContext {
  logger: ILogger;
  memory?: MemoryPort;
}

/** Wraps a node: failures carry the step name and every execution is recorded with its output. */
function step(
  name: string,
  { logger, memory }: StepContext,
  fn: (state: ArticleWorkflowState) => Promise<ArticleWorkflowUpdate>
): (state: ArticleWorkflowState) => Promise<ArticleWorkflowUpdate> {
  const record = async (
    state: ArticleWorkflowState,
    startedAt: string,
    result: ({ output: ArticleWorkflowUpdate } | { error: WorkflowStepError }) & {
      usage: LlmUsage;
      model?: string;
      promptHash?: string;
    }
  ): Promise<void> => {
    if (!memory || !state.workflowId) {
      return;
    }
    try {
      await memory.recordStep({
        workflowId: state.workflowId,
        step: name,
        startedAt,
        completedAt: new Date().toISOString(),
        usage: result.usage,
        ...(result.model ? { model: result.model } : {}),
        ...(result.promptHash ? { promptHash: result.promptHash } : {}),
        ...("output" in result
          ? { status: "succeeded", output: result.output }
          : {
              status: "failed",
              errorCode: result.error.code,
              errorMessage: result.error.message
            })
      });
    } catch (error) {
      // Step artifacts are an audit trail; losing one must not fail the run.
      logger.warn("Could not record workflow step", {
        step: name,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  };

  return async (state) => {
    const attempts = attemptCounter.getStore();
    const attempt = (attempts?.get(name) ?? 0) + 1;

    return withLogContext({ step: name, attempt }, async () => {
      if (state.completedSteps?.includes(name)) {
        logger.info("Skipping step completed in a previous attempt");
        return {};
      }
      attempts?.set(name, attempt);

      const startedAt = new Date().toISOString();
      const started = Date.now();
      const usageBefore = currentUsage();
      const modelsBefore = currentModels().length;
      const promptsBefore = currentPromptHashes().length;
      /** The first prompt this execution sent: the effective text of the step (retries only append to it). */
      const promptUsed = () => currentPromptHashes()[promptsBefore];
      /** The model(s) the providers reported for the calls of this execution. */
      const modelUsed = () =>
        [...new Set(currentModels().slice(modelsBefore))].join(", ") || undefined;
      try {
        const output = await fn(state);
        await record(state, startedAt, {
          output,
          usage: usageSince(usageBefore, currentUsage()),
          model: modelUsed(),
          promptHash: promptUsed()
        });
        logger.info("Step finished", { outcome: "succeeded", durationMs: Date.now() - started });
        return output;
      } catch (error) {
        const stepError =
          error instanceof WorkflowStepError ? error : new WorkflowStepError(name, error);
        await record(state, startedAt, {
          error: stepError,
          usage: usageSince(usageBefore, currentUsage()),
          model: modelUsed(),
          promptHash: promptUsed()
        });
        logger.error("Step finished", {
          outcome: "failed",
          durationMs: Date.now() - started,
          errorCode: stepError.code,
          error: stepError.message
        });
        throw stepError;
      }
    });
  };
}

export function createArticleGenerationWorkflow(
  options: CreateArticleGenerationWorkflowOptions
): ArticleGenerationWorkflow {
  const { publisher, taxonomy, memory, maxTags = 5 } = options;
  const logger = withScope(options.logger);
  const llm = trackUsage(options.llm, logger, options.budget);
  const defaultCategory = options.defaultCategory ?? "General";
  const qualityRules = options.quality?.rules ?? {};
  const allowDuplicates = options.allowDuplicates ?? false;
  const semantic = options.semantic;
  const policy = options.publicationPolicy ?? "draft";
  const maxRegenerations = Math.max(0, options.quality?.maxAttempts ?? 2);
  const baseRules: ArticleValidationRules = { ...DEFAULT_ARTICLE_RULES, ...qualityRules };
  const contentLanguage = options.contentLanguage ?? "en";

  /**
   * The word range is the brief's own, else the quality configuration's (scaled by the article
   * type, ADR-063), so writer and gate agree.
   */
  function resolveBrief(brief: ArticleBrief): ResolvedArticleBrief {
    const typeWords = brief.articleType
      ? articleTypeWords(brief.articleType, baseRules)
      : undefined;
    const resolved = {
      ...brief,
      language: brief.language ?? contentLanguage,
      ...((brief.audience ?? options.briefDefaults?.audience)
        ? { audience: brief.audience ?? options.briefDefaults?.audience }
        : {}),
      ...((brief.tone ?? options.briefDefaults?.tone)
        ? { tone: brief.tone ?? options.briefDefaults?.tone }
        : {}),
      minWords: brief.minWords ?? typeWords?.minWords ?? baseRules.minWords,
      maxWords: brief.maxWords ?? typeWords?.maxWords ?? baseRules.maxWords
    };
    // A range that the configuration alone makes empty stays the gate's business, as before.
    const fromBrief = brief.minWords !== undefined || brief.maxWords !== undefined;
    if (fromBrief && resolved.minWords > resolved.maxWords) {
      throw new z.ZodError([
        {
          code: z.ZodIssueCode.custom,
          path: [brief.minWords === undefined ? "maxWords" : "minWords"],
          message: `The word range ${resolved.minWords}-${resolved.maxWords} is empty once combined with the quality limits (OPENBLOG_QUALITY_MIN_WORDS/MAX_WORDS); give both minWords and maxWords`
        }
      ]);
    }
    return resolved;
  }

  /** The language a stored run was started with, so approving it publishes it as it was written. */
  async function approvalLanguage(workflowId: string): Promise<string | undefined> {
    const stored = await memory?.loadWorkflow(workflowId);
    return stored ? storedBrief(stored).language : undefined;
  }

  /** Hands an outcome to the notifier. A notification can never change the run: its failure is only logged. */
  async function announce(notification: RunNotification): Promise<void> {
    if (!options.notifier) {
      return;
    }
    try {
      await options.notifier.notify(notification);
    } catch (error) {
      logger.warn("Notification could not be delivered", {
        event: notification.event,
        workflowId: notification.workflowId,
        error: error instanceof Error ? error.name : "unknown"
      });
    }
  }

  /** The source pages as the planner and writer see them; none for a run without sources. */
  function sourceNotes(state: ArticleWorkflowState): SourceNote[] | undefined {
    return state.sources?.map(({ url, title, text }) => ({ url, title, text }));
  }

  function requiredBrief(state: ArticleWorkflowState): ResolvedArticleBrief {
    return required(state.brief, "brief");
  }

  /** The tracked LLM, asking for the model configured for `agent` (if any) on every call. */
  const llmFor = (agent: AgentModelKey): LlmPort => {
    const model = options.models?.[agent];
    return model ? { id: llm.id, generate: (request) => llm.generate({ ...request, model }) } : llm;
  };
  /** The agents of a run of `type`: built once per type, with that type's prompt overrides (ADR-063). */
  const agentSets = new Map<ArticleType | undefined, ReturnType<typeof buildAgents>>();
  function buildAgents(type: ArticleType | undefined) {
    const prompts = overridesFor(options.prompts, type);
    return {
      planner: createPlannerAgent(llmFor("planner"), { promptTemplate: prompts.planner }),
      writer: createWriterAgent(llmFor("writer"), { promptTemplate: prompts.writer }),
      editor: createEditorAgent(llmFor("editor"), { promptTemplate: prompts.editor }),
      seo: createSeoAgent(llmFor("seo"), { promptTemplate: prompts.seo }),
      classification: createClassificationAgent(llmFor("classification"), {
        promptTemplate: prompts.classification
      }),
      review: createEditorialReviewAgent(llmFor("review"), { promptTemplate: prompts.review })
    };
  }
  function agents(state: ArticleWorkflowState) {
    const type = state.brief?.articleType;
    let set = agentSets.get(type);
    if (!set) {
      set = buildAgents(type);
      agentSets.set(type, set);
    }
    return set;
  }
  const factCheckEnabled = options.factCheck?.enabled ?? false;
  const factCheckAgent = createFactCheckAgent(llmFor("review"));
  const linksEnabled =
    (options.internalLinks?.max ?? 0) > 0 && memory?.listPublishedArticles !== undefined;
  const reviewEnabled = options.review?.enabled ?? false;
  const coverEnabled = options.coverImage !== undefined;
  const reviewMinScore = options.review?.minScore ?? 7;

  const stepContext: StepContext = { logger, memory };

  const workflow = new StateGraph(graphState)
    .addNode(
      "read_sources",
      step("read_sources", stepContext, async (state) => {
        const urls = requiredBrief(state).sources ?? [];
        const reading = options.sources;
        if (!reading) {
          throw new SourceError(
            "sources_unavailable",
            "The brief names source pages but no source reader is configured"
          );
        }
        const allowPartial = reading.allowPartial ?? false;
        // Every page gets an equal share of the total budget, never more than the per-page limit.
        const maxChars = Math.min(
          reading.maxCharsPerSource ?? 6000,
          Math.floor((reading.maxCharsTotal ?? 15000) / urls.length)
        );

        const documents: SourceDocumentState[] = [];
        const skipped: Array<z.infer<typeof skippedSourceSchema>> = [];
        for (const url of urls) {
          try {
            documents.push(await reading.reader.read(url, { maxChars }));
          } catch (error) {
            const where = new URL(url);
            const failure = {
              url,
              code: errorCode(error),
              message: `${where.origin}${where.pathname}: ${error instanceof Error ? error.message : String(error)}`
            };
            if (!allowPartial) {
              throw new SourceError(failure.code, failure.message);
            }
            logger.warn("Source page skipped", failure);
            skipped.push(failure);
          }
        }
        if (documents.length === 0) {
          throw new SourceError("sources_failed", "None of the source pages could be read");
        }

        logger.info("Source pages read", {
          read: documents.length,
          skipped: skipped.length,
          characters: documents.reduce((total, document) => total + document.text.length, 0)
        });

        return { sources: documents, ...(skipped.length > 0 ? { skippedSources: skipped } : {}) };
      })
    )
    .addNode(
      "planner",
      step("planner", stepContext, async (state) => {
        const input = {
          topic: state.topic,
          brief: requiredBrief(state),
          sources: sourceNotes(state)
        };

        if (memory && state.workflowId) {
          await memory.savePrompt({
            workflowId: state.workflowId,
            promptType: "planner",
            content: agents(state).planner.buildPrompt(input)
          });
        }

        const outline = plannerOutlineSchema.parse(await agents(state).planner.run(input));

        logger.info("Planner output ready", { outline, topic: state.topic });

        return { outline };
      })
    )
    .addNode(
      "find_links",
      step("find_links", stepContext, async (state) => {
        const brief = requiredBrief(state);
        const published = await memory!.listPublishedArticles!({
          publisherId: options.internalLinks?.publisherId
        });
        const query = {
          topic: state.topic,
          targetKeyword: brief.targetKeyword,
          secondaryKeywords: brief.secondaryKeywords,
          outline: state.outline
        };
        // Meaning first when an index can tell it (ADR-065); a failure falls back to words.
        let ranking: RelatedRanking | undefined;
        if (semantic?.relatedness && published.length > 0) {
          try {
            ranking = {
              similarity: await semantic.relatedness({
                text: relatedQueryText(query),
                candidates: published.map((article) => ({
                  kind: article.workflowId ? ("article" as const) : ("post" as const),
                  key: article.workflowId ?? article.url,
                  text: relatedArticleText(article)
                }))
              }),
              minSimilarity: options.internalLinks?.minSimilarity ?? 0.5
            };
          } catch (error) {
            logger.warn("Related articles ranked by words: embeddings failed", {
              error: error instanceof Error ? error.message : String(error)
            });
          }
        }
        const internalLinks = selectRelatedArticles(
          query,
          published,
          options.internalLinks?.max ?? 0,
          ranking
        );
        logger.info("Related articles selected", {
          candidates: published.length,
          fromSite: published.filter((article) => !article.workflowId).length,
          rankedBy: ranking ? "meaning" : "words",
          offered: internalLinks.length
        });
        return { internalLinks };
      })
    )
    .addNode(
      "writer",
      step("writer", stepContext, async (state) => {
        const input = {
          topic: state.topic,
          outline: required(state.outline, "outline"),
          feedback: state.qualityFeedback,
          reviewerFeedback: state.reviewerFeedback,
          previousArticle: state.previousArticle,
          brief: requiredBrief(state),
          sources: sourceNotes(state),
          internalLinks: state.internalLinks,
          minWords: requiredBrief(state).minWords,
          maxWords: requiredBrief(state).maxWords
        };

        if (memory && state.workflowId) {
          await memory.savePrompt({
            workflowId: state.workflowId,
            promptType: "writer",
            content: agents(state).writer.buildPrompt(input)
          });
        }

        const article = nonEmptyTextSchema.parse(await agents(state).writer.run(input));

        logger.info("Writer output ready", { articleLength: article.length, topic: state.topic });

        return { article };
      })
    )
    .addNode(
      "editor",
      step("editor", stepContext, async (state) => {
        const editorOutput = await agents(state).editor.run({
          rawText: required(state.article, "article"),
          brief: requiredBrief(state)
        });
        const editedText = nonEmptyTextSchema.parse(editorOutput.editedText);

        logger.info("Editor output ready", {
          changesSummary: editorOutput.changesSummary,
          topic: state.topic
        });

        return { editedText };
      })
    )
    .addNode(
      "fact_check",
      step("fact_check", stepContext, async (state) => {
        const brief = requiredBrief(state);
        const sources = required(sourceNotes(state), "sources");
        const urlOf = (n: number | null) => (n === null ? null : (sources[n - 1]?.url ?? null));
        const stored = (claims: Awaited<ReturnType<typeof factCheckAgent.verify>>) =>
          claims.map((claim) => ({ ...claim, url: urlOf(claim.source) }));
        const input = { sources, language: brief.language };

        let editedText = currentArticle(state);
        const first = await factCheckAgent.verify({ ...input, article: editedText });
        const problems = first.filter((claim) => claim.verdict !== "supported");
        let claims = first;
        if (problems.length > 0) {
          editedText = nonEmptyTextSchema.parse(
            await factCheckAgent.fix({ ...input, article: editedText, claims: problems })
          );
          claims = await factCheckAgent.verify({ ...input, article: editedText });
        }
        const left = claims.filter((claim) => claim.verdict !== "supported");

        logger[left.length > 0 ? "warn" : "info"]("Fact-check finished", {
          claims: first.length,
          corrected: problems.length,
          unsupported: left.length,
          topic: state.topic
        });

        return {
          editedText,
          verification: {
            checkedAt: new Date().toISOString(),
            checked: first.length,
            sources: sources.length,
            claims: stored(claims),
            corrected: stored(problems)
          }
        };
      })
    )
    .addNode(
      "seo",
      step("seo", stepContext, async (state) => {
        const seoOutput = seoOutputSchema.parse(
          await agents(state).seo.run({
            outline: required(state.outline, "outline"),
            articleText: currentArticle(state),
            brief: requiredBrief(state)
          })
        );

        logger.info("SEO output ready", { slug: seoOutput.slug, topic: state.topic });

        return { seoOutput };
      })
    )
    .addNode(
      "duplicate_check",
      step("duplicate_check", stepContext, async (state) => {
        const seoOutput = required(state.seoOutput, "seoOutput");
        let duplicate: DuplicateInfo | undefined;

        const stored =
          memory && state.workflowId
            ? await memory.findDuplicateArticle({
                workflowId: state.workflowId,
                slug: seoOutput.slug,
                title: seoOutput.title
              })
            : null;
        if (stored) {
          duplicate = { matchedOn: stored.matchedOn, workflowId: stored.workflowId };
        } else {
          const remote = await publisher.findExisting?.({ slug: seoOutput.slug });
          // The draft this very run sent before it was revised is updated, not a duplicate.
          if (remote && state.ownSlug !== seoOutput.slug) {
            duplicate = {
              matchedOn: "remote",
              remote: remote.url ?? remote.id ?? seoOutput.slug
            };
          }
        }

        if (semantic) {
          const text = semanticArticleText(seoOutput);
          if (!duplicate) {
            const match = await semantic.findSimilar({
              text,
              excludeWorkflowId: state.workflowId
            });
            if (match) {
              duplicate = {
                matchedOn: "semantic",
                workflowId: match.workflowId,
                score: match.score
              };
            }
          }
          // Later runs are compared with this article unless the policy stops it here.
          if (state.workflowId && (!duplicate || state.force)) {
            await semantic.remember({ workflowId: state.workflowId, text });
          }
        }

        if (duplicate) {
          logger[state.force ? "warn" : "error"](
            state.force
              ? "Duplicate slug or title allowed by force"
              : "Duplicate slug or title detected",
            { ...duplicate, slug: seoOutput.slug, title: seoOutput.title, topic: state.topic }
          );
        }

        return { duplicate };
      })
    )
    .addNode(
      "quality",
      step("quality", stepContext, async (state) => {
        const { passed, violations } = validateArticle(
          {
            article: currentArticle(state),
            draft: state.article,
            outline: state.outline,
            seo: state.seoOutput,
            keyword: requiredBrief(state).targetKeyword,
            language: requiredBrief(state).language,
            articleType: requiredBrief(state).articleType,
            numberedSources: state.sources?.map((source) => [source.url, source.finalUrl]),
            unsupportedClaims: state.verification?.claims
              .filter((claim) => claim.verdict !== "supported")
              .map((claim) => claim.claim),
            sources: state.sources
              ? [...new Set(state.sources.flatMap((source) => [source.url, source.finalUrl]))]
              : undefined,
            internalLinks: state.internalLinks
              ? {
                  urls: state.internalLinks.map((link) => link.url),
                  origins: options.internalLinks?.siteOrigin
                    ? [options.internalLinks.siteOrigin]
                    : []
                }
              : undefined
          },
          {
            ...qualityRules,
            minWords: requiredBrief(state).minWords,
            maxWords: requiredBrief(state).maxWords
          }
        );
        const llmUsage = currentUsage();
        const decision = passed
          ? "pass"
          : state.regenerations < maxRegenerations
            ? "regenerate"
            : "needs_review";

        logger[passed ? "info" : "warn"]("Quality gate decision", {
          decision,
          regenerations: state.regenerations,
          maxRegenerations,
          violations: violations.map((violation) => violation.code),
          llmCalls: llmUsage.calls,
          totalTokens: llmUsage.totalTokens,
          topic: state.topic
        });

        return { qualityPassed: passed, qualityViolations: violations, llmUsage };
      })
    )
    .addNode(
      "editorial_review",
      step("editorial_review", stepContext, async (state) => {
        const seoOutput = required(state.seoOutput, "seoOutput");
        const review = await agents(state).review.run({
          outline: required(state.outline, "outline"),
          articleText: currentArticle(state),
          title: seoOutput.title,
          metaDescription: seoOutput.metaDescription
        });
        const passed = review.overall >= reviewMinScore;

        logger[passed ? "info" : "warn"]("Editorial review decision", {
          decision: passed ? "pass" : "needs_review",
          overall: review.overall,
          minScore: reviewMinScore,
          scores: review.scores,
          topic: state.topic
        });

        if (passed) {
          return { review };
        }
        const violation: QualityViolation = {
          code: "editorial_review_below_threshold",
          severity: "error",
          message: `Editorial review scored ${review.overall}/10, below the minimum ${reviewMinScore}: ${review.rationale}`
        };
        return {
          review,
          qualityPassed: false,
          qualityViolations: [...(state.qualityViolations ?? []), violation]
        };
      })
    )
    .addNode(
      "regenerate",
      step("regenerate", stepContext, async (state) => {
        // The writer, editor, seo and quality nodes must run again, also on a resumed run.
        const redo = [
          "writer",
          "editor",
          "fact_check",
          "seo",
          "duplicate_check",
          "quality",
          "editorial_review"
        ];
        return {
          regenerations: state.regenerations + 1,
          qualityFeedback: formatViolations(state.qualityViolations ?? []),
          completedSteps: (state.completedSteps ?? []).filter((name) => !redo.includes(name))
        };
      })
    )
    .addNode(
      "classification",
      step("classification", stepContext, async (state) => {
        const availableCategories = taxonomy ? await taxonomy.listCategories() : [defaultCategory];
        const availableTags = taxonomy ? await taxonomy.listTags() : [];

        const { category, tags } = classificationSchema.parse(
          await agents(state).classification.run({
            articleText: currentArticle(state),
            availableCategories,
            availableTags,
            maxTags
          })
        );

        logger.info("Classification output ready", { category, tags, topic: state.topic });

        return { category, tags };
      })
    )
    .addNode(
      "cover_image",
      step("cover_image", stepContext, async (state) => {
        const seoOutput = required(state.seoOutput, "seoOutput");
        const brief = requiredBrief(state);
        const { cover } = await options.coverImage!.choose(
          {
            workflowId: required(state.workflowId, "workflowId"),
            title: seoOutput.title,
            keyword: brief.targetKeyword,
            summary: seoOutput.metaDescription,
            language: brief.language
          },
          { llm: llmFor("seo") }
        );
        recordExternalCost(cover?.costUsd ?? 0);
        logger.info("Cover image chosen", {
          source: cover?.source ?? "none",
          license: cover?.license ?? undefined,
          relevance: cover?.relevance ?? undefined
        });
        return { cover };
      })
    )
    .addNode(
      "finish",
      step("finish", stepContext, async (state) => {
        const verification = state.verification;
        const finishedText = finishArticle(currentArticle(state), {
          language: requiredBrief(state).language,
          ...(state.cover ? { cover: creditOf(state.cover) } : {}),
          sources: state.sources?.map(({ url, title }) => ({ url, title })),
          verification: verification && {
            checkedAt: verification.checkedAt,
            claims: verification.checked,
            sources: verification.sources,
            corrected: Math.max(
              0,
              verification.corrected.length -
                verification.claims.filter((claim) => claim.verdict !== "supported").length
            )
          },
          aiNote: options.finishing?.aiNote ?? false,
          ...(state.workflowId && options.finishing?.pixel?.(state.workflowId)
            ? { pixel: options.finishing.pixel(state.workflowId) }
            : {})
        });
        return { finishedText };
      })
    )
    .addNode(
      "publisher",
      step("publisher", stepContext, async (state) => {
        const seoOutput = required(state.seoOutput, "seoOutput");

        const articleForPublishing: PublishArticle = {
          title: seoOutput.title,
          slug: seoOutput.slug,
          summary: seoOutput.metaDescription,
          content: publishedArticle(state),
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          tags: required(state.tags, "tags"),
          category: required(state.category, "category"),
          author: "OpenBlogAgent",
          language: requiredBrief(state).language,
          revisesDraft: state.ownSlug === seoOutput.slug,
          cover: publishCover(state.cover, requiredBrief(state).language),
          // Only this policy ever sends a live post straight from a run.
          status: policy === "publish_if_gate_passes" ? "publish" : "draft"
        };

        // The publisher manager logs the outcome; the run's status is decided in `run`.
        const publishResult = publishResultSchema.parse(
          await publisher.publish(articleForPublishing)
        );

        return { publishResult };
      })
    )
    // A run without sources is exactly the run it was before they existed.
    .addConditionalEdges(START, (state) =>
      state.brief?.sources?.length ? "read_sources" : "planner"
    )
    .addEdge("read_sources", "planner")
    .addConditionalEdges("planner", () => (linksEnabled ? "find_links" : "writer"))
    .addEdge("find_links", "writer")
    .addEdge("writer", "editor")
    .addConditionalEdges("editor", (state) =>
      factCheckEnabled && state.sources?.length ? "fact_check" : "seo"
    )
    .addEdge("fact_check", "seo")
    .addEdge("seo", "duplicate_check")
    .addConditionalEdges("duplicate_check", (state) =>
      state.duplicate && !state.force ? END : "quality"
    )
    .addConditionalEdges("quality", (state) => {
      if (!state.qualityPassed) {
        return state.regenerations < maxRegenerations ? "regenerate" : "classification";
      }
      return reviewEnabled ? "editorial_review" : "classification";
    })
    .addEdge("editorial_review", "classification")
    .addEdge("regenerate", "writer")
    // A rejected article is still classified so a reviewer can publish it later.
    // Only an article that passed the checks gets a cover: a parked one may never be published.
    .addConditionalEdges("classification", (state) =>
      coverEnabled && state.qualityPassed ? "cover_image" : "finish"
    )
    .addEdge("cover_image", "finish")
    .addConditionalEdges("finish", (state) =>
      state.qualityPassed && !state.hold && policy !== "publish_after_approval" ? "publisher" : END
    )
    .addEdge("publisher", END)
    .compile();

  /**
   * The stored article a new topic is semantically close to. Only saves the generation: when the
   * embeddings provider fails here the run goes on and `duplicate_check` decides after SEO.
   */
  async function findSemanticTopic(topic: string, workflowId: string | undefined) {
    try {
      return await semantic!.findSimilar({ text: topic, excludeWorkflowId: workflowId });
    } catch (error) {
      logger.warn("Semantic topic check skipped: embeddings unavailable", {
        topic,
        error: error instanceof Error ? error.message : String(error)
      });
      return null;
    }
  }

  /** Ends a run the duplicate policy refused: no further provider calls, nothing published. */
  async function stopAsDuplicate(
    brief: ResolvedArticleBrief,
    workflowMemory: { workflowId: string } | null,
    duplicate: DuplicateInfo,
    step: string
  ): Promise<DuplicateWorkflowResult> {
    const where = duplicate.workflowId ? `run ${duplicate.workflowId}` : duplicate.remote;
    const failure: WorkflowFailure = {
      step,
      code: `duplicate_${duplicate.matchedOn}`,
      message:
        duplicate.matchedOn === "topic"
          ? `This topic was already published (${where}); use --force to generate it again`
          : duplicate.matchedOn === "semantic"
            ? `A stored article is semantically similar (score ${duplicate.score?.toFixed(3)}, ${where}); use --force to generate it anyway`
            : `An article with the same ${duplicate.matchedOn === "remote" ? "slug" : duplicate.matchedOn} already exists (${where}); use --force to publish anyway`
    };

    if (memory && workflowMemory) {
      await memory.markDuplicate({
        workflowId: workflowMemory.workflowId,
        duplicateOfWorkflowId: duplicate.workflowId ?? null,
        failedStep: failure.step,
        errorCode: failure.code,
        errorMessage: failure.message
      });
    }
    const { topic } = brief;
    await announce({
      event: "duplicate",
      workflowId: workflowMemory?.workflowId,
      topic,
      status: "duplicate",
      errorCode: failure.code,
      errorMessage: failure.message
    });
    logger.warn("Article workflow stopped by the duplicate policy", {
      topic,
      workflow: ARTICLE_GENERATION_WORKFLOW_NAME,
      ...duplicate,
      errorCode: failure.code
    });

    return {
      status: "duplicate",
      workflowId: workflowMemory?.workflowId,
      topic,
      brief,
      failure,
      duplicateOf: duplicate
    };
  }

  async function execute(
    brief: ResolvedArticleBrief,
    workflowMemory: { workflowId: string } | null,
    force: boolean,
    restored: ArticleWorkflowUpdate = {},
    priorUsage: LlmUsage = emptyUsage(),
    hold = false
  ): Promise<ArticleWorkflowResult> {
    const { topic } = brief;
    // A held run behaves as `publish_after_approval`: the calendar approves it at its slot.
    const runPolicy: PublicationPolicy = hold ? "publish_after_approval" : policy;
    logger.info("Starting article workflow", {
      topic,
      workflow: ARTICLE_GENERATION_WORKFLOW_NAME
    });

    try {
      if (memory && workflowMemory) {
        await memory.markRunning(workflowMemory.workflowId);
      }

      const finalState = await withUsageTracking(
        () =>
          workflow.invoke({
            ...restored,
            topic,
            brief,
            force,
            hold,
            workflowId: workflowMemory?.workflowId
          }),
        priorUsage
      );

      if (finalState.duplicate && !force) {
        return await stopAsDuplicate(
          brief,
          workflowMemory,
          finalState.duplicate,
          "duplicate_check"
        );
      }

      const output: ArticleWorkflowOutput = {
        article: required(finalState.article, "article"),
        category: required(finalState.category, "category"),
        editedText: publishedArticle({
          ...finalState,
          editedText: required(finalState.editedText, "editedText")
        }),
        seoOutput: required(finalState.seoOutput, "seoOutput"),
        tags: required(finalState.tags, "tags"),
        topic: finalState.topic,
        brief,
        review: finalState.review
      };
      const publishResult = finalState.publishResult;
      const needsReview = !required(finalState.qualityPassed, "qualityPassed");
      const violations = finalState.qualityViolations ?? [];
      const awaitingApproval =
        !needsReview &&
        (runPolicy === "publish_after_approval" ||
          (runPolicy === "draft" && publishResult?.success === true));
      const failure: WorkflowFailure | undefined = needsReview
        ? {
            step: "quality",
            code: "quality_gate_failed",
            message: `Article rejected by the quality gate: ${violations
              .filter((violation) => violation.severity === "error")
              .map((violation) => violation.code)
              .join(", ")}`
          }
        : awaitingApproval || publishResult?.success
          ? undefined
          : {
              step: "publisher",
              code: publishResult?.error?.code ?? "publish_failed",
              message: publishResult?.error?.message ?? "Publisher did not confirm the publication"
            };
      const status: WorkflowRunStatus = needsReview
        ? "needs_review"
        : failure
          ? "failed"
          : awaitingApproval
            ? "awaiting_approval"
            : "published";

      if (memory && workflowMemory) {
        await memory.finishWorkflow({
          workflowId: workflowMemory.workflowId,
          status,
          ...output,
          publishResult: publishResult && { ...publishResult },
          gatePassed: !needsReview,
          failedStep: failure?.step,
          errorCode: failure?.code,
          errorMessage: failure?.message
        });
      }

      await announce({
        event: needsReview
          ? "needs_review"
          : failure
            ? "failed"
            : awaitingApproval
              ? "awaiting_approval"
              : "published",
        workflowId: workflowMemory?.workflowId,
        topic,
        title: output.seoOutput.title,
        status,
        errorCode: failure?.code,
        errorMessage: failure?.message
      });

      if (needsReview) {
        logger.warn("Article workflow needs review", {
          topic,
          workflow: ARTICLE_GENERATION_WORKFLOW_NAME,
          regenerations: finalState.regenerations,
          violations: violations.map((violation) => violation.code),
          llmCalls: finalState.llmUsage?.calls,
          totalTokens: finalState.llmUsage?.totalTokens
        });
      } else if (failure) {
        logger.error("Article workflow failed", {
          topic,
          workflow: ARTICLE_GENERATION_WORKFLOW_NAME,
          failedStep: failure.step,
          errorCode: failure.code,
          error: failure.message
        });
      } else if (awaitingApproval) {
        logger.info("Article workflow waiting for approval", {
          topic,
          workflow: ARTICLE_GENERATION_WORKFLOW_NAME,
          policy: runPolicy,
          workflowId: workflowMemory?.workflowId
        });
      } else {
        logger.info("Article workflow completed", {
          articleLength: output.article.length,
          topic,
          workflow: ARTICLE_GENERATION_WORKFLOW_NAME
        });
      }

      const id = workflowMemory?.workflowId;

      if (failure && needsReview) {
        return { ...output, workflowId: id, status: "needs_review", failure, violations };
      }

      if (awaitingApproval) {
        return { ...output, workflowId: id, status: "awaiting_approval", publishResult };
      }

      return failure
        ? { ...output, workflowId: id, status: "failed", failure, publishResult }
        : {
            ...output,
            workflowId: id,
            status: "published",
            publishResult: required(publishResult, "publishResult")
          };
    } catch (error) {
      if (memory && workflowMemory) {
        await memory.failWorkflow({
          workflowId: workflowMemory.workflowId,
          errorMessage: error instanceof Error ? error.message : String(error),
          failedStep: error instanceof WorkflowStepError ? error.step : undefined,
          errorCode: error instanceof WorkflowStepError ? error.code : undefined
        });
      }
      const code = errorCode(error);
      await announce({
        event: code === "budget_exceeded" ? "budget_exceeded" : "failed",
        workflowId: workflowMemory?.workflowId,
        topic,
        status: "failed",
        errorCode: code,
        errorMessage: error instanceof Error ? error.message : String(error)
      });

      throw error;
    }
  }

  /** The stored run, if a reviewer may act on it; otherwise the error that says why. */
  async function loadReviewable(workflowId: string) {
    if (!memory) {
      throw new ReviewError("memory_unavailable", "Reviewing an article requires a memory store");
    }
    const stored = await memory.loadWorkflow(workflowId);
    if (!stored) {
      throw new ReviewError("not_found", `Workflow ${workflowId} was not found`);
    }
    if (stored.status === "published") {
      throw new ReviewError("already_published", `Workflow ${workflowId} is already published`);
    }
    if (stored.status === "rejected") {
      throw new ReviewError("already_rejected", `Workflow ${workflowId} was already rejected`);
    }
    if (!REVIEWABLE_STATUSES.includes(stored.status)) {
      throw new ReviewError(
        "invalid_state",
        `Workflow ${workflowId} is ${stored.status}; only needs_review and awaiting_approval runs can be rejected or revised`
      );
    }
    return stored;
  }

  const workflowApi: ArticleGenerationWorkflow = {
    name: ARTICLE_GENERATION_WORKFLOW_NAME,
    async run(input: ArticleWorkflowInput): Promise<ArticleWorkflowResult> {
      return (await workflowApi.begin(input)).execute();
    },

    async begin(input: ArticleWorkflowInput): Promise<PendingRun> {
      const {
        force: requestedForce,
        hold,
        ...parsedBrief
      } = articleWorkflowInputSchema.parse(input);
      // Resolved before anything is stored or sent to a provider: an unusable brief fails here.
      const brief = resolveBrief(parsedBrief);
      const { topic } = brief;
      const force = Boolean(requestedForce) || allowDuplicates;
      const workflowMemory = memory
        ? await memory.beginWorkflow({
            workflowName: ARTICLE_GENERATION_WORKFLOW_NAME,
            topic,
            settingsVersion: options.settingsVersion ?? null,
            // The brief as given, plus the language it resolved to so that resume and approve keep
            // it; the word range stays unresolved so a resume follows later changes to the limits.
            metadata: {
              brief: { ...parsedBrief, language: brief.language },
              ...(force ? { force: true } : {}),
              ...(hold ? { hold: true } : {})
            }
          })
        : null;

      // Without a memory store there is no stored id; a throwaway one still correlates the lines.
      const runId = workflowMemory?.workflowId ?? randomUUID();
      return {
        workflowId: workflowMemory?.workflowId,
        execute: () =>
          inRun(runId, [], async () => {
            if (workflowMemory?.isDuplicate) {
              const duplicate: DuplicateInfo = {
                matchedOn: "topic",
                workflowId: workflowMemory.duplicateOfWorkflowId ?? undefined
              };
              if (!force) {
                return stopAsDuplicate(brief, workflowMemory, duplicate, "duplicate_topic_check");
              }
              logger.warn("Duplicate topic allowed by force", { topic, ...duplicate });
            } else if (semantic && !force) {
              const match = await findSemanticTopic(topic, workflowMemory?.workflowId);
              if (match) {
                return stopAsDuplicate(
                  brief,
                  workflowMemory,
                  { matchedOn: "semantic", workflowId: match.workflowId, score: match.score },
                  "duplicate_topic_check"
                );
              }
            }

            return execute(brief, workflowMemory, force, {}, emptyUsage(), Boolean(hold));
          })
      };
    },

    async approve(workflowId: string, input: ApprovalInput): Promise<ApprovalResult> {
      if (!memory) {
        throw new ApprovalError(
          "memory_unavailable",
          "Approving an article requires a memory store"
        );
      }
      const stored = await memory.loadArticle(workflowId);
      return inRun(workflowId, [], async () => {
        if (!stored) {
          throw new ApprovalError("not_found", `No stored article for workflow ${workflowId}`);
        }

        const { article } = stored;
        if (stored.workflowStatus === "rejected" || article.reviewState === "rejected") {
          throw new ApprovalError(
            "already_rejected",
            `The article of workflow ${workflowId} was rejected; generate it again instead`
          );
        }
        if (article.reviewState === "published") {
          throw new ApprovalError(
            "already_published",
            `The article of workflow ${workflowId} is already published`
          );
        }

        const overrideReason = input.overrideReason?.trim() || undefined;
        const gatePassed = article.gatePassed === true;
        if (!gatePassed && !overrideReason) {
          throw new ApprovalError(
            "gate_not_passed",
            `The article of workflow ${workflowId} did not pass the quality gate; approve it with an override reason to publish it anyway`
          );
        }

        const description = article.seo.metaDescription;
        if (!article.title || !article.slug || typeof description !== "string") {
          throw new ApprovalError(
            "not_publishable",
            `The stored article of workflow ${workflowId} has no title, slug or description`
          );
        }

        await memory.beginApproval({
          workflowId,
          approvedBy: input.approvedBy,
          overrideReason: gatePassed ? undefined : overrideReason
        });
        logger.info("Article approved", {
          workflowId,
          approvedBy: input.approvedBy,
          overridden: !gatePassed,
          overrideReason: gatePassed ? undefined : overrideReason
        });

        const now = new Date().toISOString();
        const language = (await approvalLanguage(workflowId)) ?? contentLanguage;
        const cover = restoreState((await memory.loadWorkflow(workflowId))?.steps ?? []).cover;
        // The publisher looks the slug up first, so retrying after a failed approval does not duplicate.
        const publishResult = publishResultSchema.parse(
          await publisher.publish({
            title: article.title,
            slug: article.slug,
            summary: description,
            content: article.editedMarkdown,
            createdAt: now,
            updatedAt: now,
            tags: article.tags,
            category: article.category ?? defaultCategory,
            author: "OpenBlogAgent",
            language,
            status: "publish",
            ...(input.publishAt ? { publishAt: input.publishAt } : {}),
            ...(input.schedule ? { schedule: true } : {}),
            cover: publishCover(cover, language)
          })
        );
        await memory.completeApproval({ workflowId, publishResult: { ...publishResult } });

        const result = {
          workflowId,
          title: article.title,
          slug: article.slug,
          publishResult
        };
        if (publishResult.success) {
          logger.info("Approved article published", { workflowId, slug: article.slug });
          return { ...result, status: "published" };
        }

        logger.error("Publishing the approved article failed", {
          workflowId,
          errorCode: publishResult.error?.code,
          error: publishResult.error?.message
        });
        return {
          ...result,
          status: "failed",
          failure: {
            step: "publisher",
            code: publishResult.error?.code ?? "publish_failed",
            message: publishResult.error?.message ?? "Publisher did not confirm the publication"
          }
        };
      });
    },

    async reject(workflowId: string, input: RejectInput): Promise<RejectResult> {
      const reason = input.reason.trim();
      if (!reason) {
        throw new ReviewError("invalid_input", "A rejection needs a reason");
      }
      const stored = await loadReviewable(workflowId);
      return inRun(workflowId, stored.steps, async () => {
        await memory!.rejectWorkflow({ workflowId, actor: input.rejectedBy, note: reason });
        logger.info("Article rejected", { workflowId, rejectedBy: input.rejectedBy, reason });
        return { status: "rejected", workflowId };
      });
    },

    async discard(workflowId: string, input: DiscardInput) {
      const reason = input.reason.trim();
      if (!reason) {
        throw new ReviewError("invalid_input", "Discarding a run needs a reason");
      }
      if (!memory?.discardWorkflow) {
        throw new ReviewError("memory_unavailable", "Discarding a run requires the SQLite store");
      }
      const stored = await memory.loadWorkflow(workflowId);
      if (!stored) {
        throw new ReviewError("not_found", `Workflow ${workflowId} was not found`);
      }
      if (!DISCARDABLE_STATUSES.includes(stored.status)) {
        throw new ReviewError(
          stored.status === "published"
            ? "already_published"
            : stored.status === "rejected"
              ? "already_rejected"
              : stored.status === "discarded"
                ? "already_discarded"
                : "invalid_state",
          `Workflow ${workflowId} is ${stored.status} and cannot be discarded`
        );
      }
      const discardWorkflow = memory.discardWorkflow.bind(memory);
      return inRun(workflowId, stored.steps, async () => {
        await discardWorkflow({ workflowId, actor: input.discardedBy, note: reason });
        logger.warn("Article run discarded", {
          workflowId,
          discardedBy: input.discardedBy,
          reason
        });
        return { status: "discarded" as const, workflowId };
      });
    },

    async revise(workflowId: string, input: ReviseInput): Promise<PendingRun> {
      const feedback = input.feedback.trim();
      if (!feedback) {
        throw new ReviewError("invalid_input", "A revision needs feedback for the writer");
      }
      const stored = await loadReviewable(workflowId);
      const article = (await memory!.loadArticle(workflowId))?.article;

      // Only the outline is kept: everything from the writer on is produced again.
      const restored = restoreState(stored.steps);
      const keepOutline = restored.completedSteps?.includes("planner") === true;
      const keepSources = restored.completedSteps?.includes("read_sources") === true;
      const keepLinks = restored.completedSteps?.includes("find_links") === true;
      // The cover is about the subject, not the wording: a revision keeps it (no second cost).
      const keepCover = restored.completedSteps?.includes("cover_image") === true;
      const lastPublish = [...stored.steps]
        .reverse()
        .find((entry) => entry.step === "publisher" && entry.status === "succeeded");
      const sentDraft =
        lastPublish !== undefined &&
        stepOutputSchemas.publisher!.parse(lastPublish.output).publishResult?.success === true;

      return {
        workflowId,
        execute: () =>
          inRun(workflowId, stored.steps, async () => {
            await memory!.recordRevision({ workflowId, actor: input.revisedBy, note: feedback });
            logger.info("Revising article workflow", {
              workflowId,
              revisedBy: input.revisedBy,
              topic: stored.topic
            });

            return execute(
              resolveBrief(storedBrief(stored)),
              { workflowId },
              stored.metadata?.force === true || allowDuplicates,
              {
                // Everything before the writer is kept: what the writer saw stays what it sees.
                ...(keepOutline
                  ? {
                      outline: restored.outline,
                      completedSteps: [
                        ...(keepSources ? ["read_sources"] : []),
                        "planner",
                        ...(keepLinks ? ["find_links"] : []),
                        ...(keepCover ? ["cover_image"] : [])
                      ]
                    }
                  : {}),
                ...(keepSources ? { sources: restored.sources } : {}),
                ...(keepLinks ? { internalLinks: restored.internalLinks } : {}),
                ...(keepCover ? { cover: restored.cover } : {}),
                reviewerFeedback: feedback,
                previousArticle: article ? stripFinishing(article.editedMarkdown) : undefined,
                ownSlug: sentDraft ? (article?.slug ?? undefined) : undefined
              },
              // The budget covers the whole run, so what the first version spent still counts.
              stored.steps.reduce(
                (total, previous) => addUsage(total, previous.usage ?? emptyUsage()),
                emptyUsage()
              ),
              stored.metadata?.hold === true
            );
          })
      };
    },

    async resume(
      workflowId: string,
      resumeOptions: { force?: boolean } = {}
    ): Promise<ArticleWorkflowResult> {
      if (!memory) {
        throw new WorkflowResumeError(
          "memory_unavailable",
          "Resuming a run requires a memory store"
        );
      }
      const stored = await memory.loadWorkflow(workflowId);
      if (!stored) {
        throw new WorkflowResumeError("not_found", `Workflow ${workflowId} was not found`);
      }
      if (stored.status === "published") {
        throw new WorkflowResumeError(
          "already_published",
          `Workflow ${workflowId} is already published`
        );
      }

      if (stored.status === "rejected") {
        throw new WorkflowResumeError(
          "already_rejected",
          `Workflow ${workflowId} was rejected and cannot be resumed`
        );
      }
      if (stored.status === "discarded") {
        throw new WorkflowResumeError(
          "already_discarded",
          `Workflow ${workflowId} was discarded and cannot be resumed`
        );
      }

      const restored = restoreState(stored.steps);
      return inRun(workflowId, stored.steps, () => {
        logger.info("Resuming article workflow", {
          topic: stored.topic,
          completedSteps: restored.completedSteps
        });

        return execute(
          resolveBrief(storedBrief(stored)),
          { workflowId },
          Boolean(resumeOptions.force) || allowDuplicates,
          restored,
          // The budget covers the whole run, so what earlier attempts spent still counts.
          stored.steps.reduce(
            (total, previous) => addUsage(total, previous.usage ?? emptyUsage()),
            emptyUsage()
          ),
          stored.metadata?.hold === true
        );
      });
    }
  };

  return workflowApi;
}
