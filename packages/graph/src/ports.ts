import type { TextGenerationProvider } from "@openblog/providers";
import type { ExistingPost, PublishArticle, PublishResult } from "@openblog/publishers";
import type { Notifier, RunNotification } from "@openblog/notify";
import type { ContentFetcher, SourceReader } from "@openblog/research";

/** Text generation. Implemented by the providers package (OpenRouter, Ollama, fallback). */
export type LlmPort = TextGenerationProvider;

/**
 * Reads external URLs (feeds, sitemaps, source pages). The only way research code may use the
 * network; implemented by the research package with SSRF protection.
 */
export type ContentFetcherPort = ContentFetcher;

/** Reads the source pages of a grounded run (fetch through the safe fetcher, then extract the text). */
export type SourceReaderPort = SourceReader;

/** Tells a person that a run needs them, after its outcome is stored. Delivery failures stay inside it. */
export type NotifierPort = Notifier;
export type { RunNotification };

/** Publishes a finished article. Implemented by `DefaultPublisherManager`. */
export interface PublishPort {
  publish(article: PublishArticle): Promise<PublishResult>;
  /** Whether the slug is already published on the target. Absent when the target cannot tell. */
  findExisting?(article: Pick<PublishArticle, "slug">): Promise<ExistingPost | null>;
}

/** Category and tag names the classification step may choose from. */
export interface TaxonomyPort {
  listCategories(): Promise<string[]>;
  listTags(): Promise<string[]>;
}

/** One stored execution of a workflow step. */
export interface StoredWorkflowStep {
  step: string;
  status: "succeeded" | "failed";
  attempt: number;
  output?: unknown;
  /** Provider usage of this execution; absent for steps stored before usage was tracked. */
  usage?: StepUsage;
  /** Model the provider reported for this execution; absent for steps stored before it was recorded or without a call. */
  model?: string;
}

/** What the provider calls of one step execution consumed. */
export interface StepUsage {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
}

/** A stored article as `approve` needs it. */
export interface StoredArticle {
  topic: string;
  title: string | null;
  slug: string | null;
  category: string | null;
  tags: string[];
  editedMarkdown: string;
  seo: Record<string, unknown>;
  reviewState: "needs_review" | "approved" | "published" | "rejected";
  /** Null when unknown (stored before the quality gate existed). */
  gatePassed: boolean | null;
}

/** The editorial review of a run, when one was made. */
export interface StoredReview {
  overall: number;
  scores: Record<string, number>;
  rationale: string;
}

/** One stored run as `list` shows it. */
export interface StoredWorkflowSummary {
  workflowId: string;
  topic: string;
  status: string;
  failedStep: string | null;
  errorCode: string | null;
  createdAt: string;
  /** The stored settings version the run started with; null when none was stored (ADR-048). */
  settingsVersion: number | null;
  /** Provider usage summed over every stored step of the run. */
  totalTokens: number;
  costUsd: number;
  /** Latest editorial review; null when the review is off or did not run. */
  review: StoredReview | null;
  /** The model each step last used (steps that made no call are absent). */
  models: Record<string, string>;
  /** The article type of the brief (ADR-063); null for a run without one. */
  articleType: string | null;
}

/** One stored execution of a step as the HTTP API shows it (without the step output). */
export interface StoredStepSummary {
  step: string;
  status: "succeeded" | "failed";
  attempt: number;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string;
  usage: StepUsage | null;
  /** Model the provider reported for this execution; null when none was recorded. */
  model: string | null;
  /** SHA-256 of the prompt this execution sent first; null when it made no call or predates the hash. */
  promptHash: string | null;
}

/**
 * A decision on a run: a rejection with its reason, a revision with the feedback, or (autopilot
 * only, ADR-058) a resume of a failed run or a discard with the reason.
 */
export interface StoredDecision {
  action: "reject" | "revise" | "resume" | "discard" | "unpublish";
  actor: string;
  note: string;
  createdAt: string;
}

/** One stored run with its steps. */
export interface StoredRunDetails extends StoredWorkflowSummary {
  errorMessage: string | null;
  completedAt: string | null;
  steps: StoredStepSummary[];
  /** Rejections and revisions, oldest first. */
  decisions: StoredDecision[];
}

/** A quality gate violation as the gate reported it. */
export interface StoredViolation {
  code: string;
  severity: string;
  message: string;
}

/** What a reviewer reads before deciding on a run: brief, stored article and latest gate result. */
export interface StoredRunArticle {
  workflowId: string;
  status: string;
  /** The brief the run was started with; null for runs stored before briefs existed. */
  brief: Record<string, unknown> | null;
  article: {
    title: string | null;
    slug: string | null;
    category: string | null;
    tags: string[];
    markdown: string;
    seo: Record<string, unknown>;
    reviewState: StoredArticle["reviewState"];
    gatePassed: boolean | null;
  } | null;
  /** The latest quality gate result; null when the gate did not run. */
  quality: { passed: boolean; violations: StoredViolation[] } | null;
  /** The latest claim check (ADR-064); null when the run had no sources or the check is off. */
  verification: StoredVerification | null;
  /**
   * The cover image (ADR-066): source, license, credit, alt text and cost; `stored` says whether a
   * file is kept for publishing. Null when none was chosen or covers are off.
   */
  cover: StoredCover | null;
}

/** A run's cover image as reported: everything but the path of the kept file. */
export type StoredCover = Omit<CoverImageRecord, "file"> & { stored: boolean };

/** One claim of a verification report. */
export interface StoredClaim {
  claim: string;
  verdict: "supported" | "unsupported" | "contradicted";
  /** 1-based number of the source; null when none backs or contradicts it. */
  source: number | null;
  url: string | null;
  excerpt: string | null;
}

/** The verification report of a run (ADR-064). */
export interface StoredVerification {
  checkedAt: string;
  /** Claims the first check found in the article as written. */
  checked: number;
  /** Sources the claims were checked against. */
  sources: number;
  /** The claims of the final article with their verdicts. */
  claims: StoredClaim[];
  /** Claims the sources did not back at first, which were rewritten or removed. */
  corrected: StoredClaim[];
}

/** Workflow bookkeeping. Implemented by `MemoryService` in the storage package. */
export interface MemoryPort {
  beginWorkflow(params: {
    workflowName: string;
    topic: string;
    metadata?: Record<string, unknown>;
    /** The settings version the run starts with; resume and revise use it again (ADR-048). */
    settingsVersion?: number | null;
  }): Promise<{
    workflowId: string;
    isDuplicate: boolean;
    duplicateOfWorkflowId: string | null;
  }>;
  savePrompt(params: {
    workflowId: string;
    promptType: "planner" | "writer";
    content: string;
  }): Promise<void>;
  /** The stored run with its step history (oldest first), or null if the id is unknown. */
  loadWorkflow(workflowId: string): Promise<{
    topic: string;
    status: string;
    /** What `beginWorkflow` stored: the article brief (`brief`) and run options such as `force`. */
    metadata?: Record<string, unknown>;
    steps: StoredWorkflowStep[];
  } | null>;
  markRunning(workflowId: string): Promise<void>;
  /**
   * Marks `started`/`running` runs idle for `staleAfterMinutes` as `interrupted` (resumable) and
   * returns their ids. Optional: only the persistent store has it.
   */
  recoverStaleRuns?(staleAfterMinutes: number, now?: Date): Promise<string[]>;
  /** The most recent runs, newest first. Optional: only the persistent store can list. */
  listWorkflows?(limit?: number): Promise<StoredWorkflowSummary[]>;
  /** One stored run with its steps; null if the id is unknown. Optional: only the persistent store has it. */
  getRunDetails?(workflowId: string): Promise<StoredRunDetails | null>;
  /** Brief, stored article and latest gate result of a run; null if the id is unknown. Optional like `getRunDetails`. */
  getRunArticle?(workflowId: string): Promise<StoredRunArticle | null>;
  /** Stores the final status together with the generated content, also when publishing failed. */
  finishWorkflow(params: {
    workflowId: string;
    status: "published" | "awaiting_approval" | "needs_review" | "failed";
    topic: string;
    article: string;
    editedText: string;
    seoOutput: Record<string, unknown>;
    category: string;
    tags: string[];
    publishResult?: Record<string, unknown>;
    /** Whether the quality gate passed; approving an article that did not needs an override. */
    gatePassed?: boolean;
    failedStep?: string;
    errorCode?: string;
    errorMessage?: string;
  }): Promise<void>;
  /** Stores the output (or error) of one step execution so a run can be audited or resumed. */
  recordStep(params: {
    workflowId: string;
    step: string;
    status: "succeeded" | "failed";
    output?: unknown;
    errorCode?: string;
    errorMessage?: string;
    startedAt: string;
    completedAt: string;
    usage?: StepUsage;
    model?: string;
    promptHash?: string;
  }): Promise<void>;
  /** Ends a run stopped by the duplicate policy; `duplicateOfWorkflowId` is null for a remote post. */
  markDuplicate(params: {
    workflowId: string;
    duplicateOfWorkflowId: string | null;
    failedStep: string;
    errorCode: string;
    errorMessage: string;
  }): Promise<void>;
  /** Live articles with a public address, newest first. Optional: only the persistent store has it. */
  listPublishedArticles?(options?: { publisherId?: string; limit?: number }): Promise<
    Array<{
      /** Null for a live post read from the blog rather than written by a run (ADR-065). */
      workflowId: string | null;
      title: string;
      slug: string | null;
      category: string | null;
      tags: string[];
      url: string;
      summary?: string | null;
    }>
  >;
  /** A published or parked article of another run with this slug or title. */
  findDuplicateArticle(params: {
    workflowId: string;
    slug: string;
    title: string;
  }): Promise<{ workflowId: string; matchedOn: "slug" | "title" } | null>;
  /** The stored article of a run, with that run's status; null if none was stored. */
  loadArticle(workflowId: string): Promise<{
    workflowStatus: string;
    article: StoredArticle;
  } | null>;
  /** Records who approved the article and when (and the override reason), before publishing. */
  beginApproval(params: {
    workflowId: string;
    approvedBy: string;
    overrideReason?: string;
  }): Promise<void>;
  /** Stores the publish that followed an approval; the article is published only on success. */
  completeApproval(params: {
    workflowId: string;
    publishResult: Record<string, unknown>;
  }): Promise<void>;
  /** Closes a stored article as rejected (terminal) and records who rejected it and why. */
  rejectWorkflow(params: { workflowId: string; actor: string; note: string }): Promise<void>;
  /** Closes a run the autopilot gave up on as `discarded` (terminal) and records the reason. */
  discardWorkflow?(params: { workflowId: string; actor: string; note: string }): Promise<void>;
  /** A published run whose post was set back to draft by the autopilot's check (ADR-059). */
  revertPublication?(params: { workflowId: string; actor: string; note: string }): Promise<void>;
  /** Records that the autopilot resumes a failed or interrupted run. */
  recordResume?(params: { workflowId: string; actor: string; note: string }): Promise<void>;
  /** Records that a reviewer sent the article back to the writer, with their feedback. */
  recordRevision(params: { workflowId: string; actor: string; note: string }): Promise<void>;
  failWorkflow(params: {
    workflowId: string;
    errorMessage: string;
    failedStep?: string;
    errorCode?: string;
  }): Promise<void>;
}

/** A stored article a new topic or article is semantically close to. */
export interface SemanticMatch {
  workflowId: string;
  title: string | null;
  /** Cosine similarity, 0 to 1. */
  score: number;
}

/**
 * Semantic duplicate detection over the embeddings of stored articles (ADR-054). Optional: without
 * it only the exact checks run and no embedding call is made.
 */
export interface SemanticIndexPort {
  /** The closest stored article of another run at or above the threshold, or null. */
  findSimilar(params: { text: string; excludeWorkflowId?: string }): Promise<SemanticMatch | null>;
  /** Stores (or replaces) the vector of a run's article so later runs are compared with it. */
  remember(params: { workflowId: string; text: string }): Promise<void>;
  /**
   * Cosine similarity of `text` with each candidate, in order (ADR-065). A candidate's vector is
   * stored by `kind` and `key` and reused while its text is unchanged. Optional.
   */
  relatedness?(params: {
    text: string;
    candidates: Array<{ kind: "article" | "post"; key: string; text: string }>;
  }): Promise<number[]>;
}

/** The text an article is embedded by: its title and meta description. */
export function semanticArticleText(article: {
  title?: string | null;
  metaDescription?: string | null;
}): string {
  return [article.title, article.metaDescription]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join("\n");
}

/** The cover image chosen for a run, as stored with its `cover_image` step (ADR-066). */
export interface CoverImageRecord {
  kind: "stock" | "generated";
  /** `openverse`, `pexels`, `unsplash`, `cloudflare` or `openai-compatible`. */
  source: string;
  /** The image file kept for publishing; null for an image shown from its source's address. */
  file: string | null;
  /** The image's own address (stock), shown as is when `file` is null. */
  url: string | null;
  contentType: string | null;
  alt: string;
  title: string | null;
  pageUrl: string | null;
  creator: string | null;
  creatorUrl: string | null;
  /** License code (`by`, `cc0`, `pexels`) and how it is named (`CC BY 2.0`). */
  license: string | null;
  licenseLabel: string | null;
  licenseUrl: string | null;
  /** Where it was found (`Openverse`, `Pexels`, `Unsplash`) and its address. */
  site: string | null;
  siteUrl: string | null;
  /** The model of a generated image. */
  model: string | null;
  /** What was searched for, and what a model was asked for. */
  query: string | null;
  prompt: string | null;
  /** Relevance of a stock photo to the article (0 to 1). */
  relevance: number | null;
  /** USD the image cost (generation); 0 for stock photos. */
  costUsd: number;
}

/**
 * Finds the cover image of an article (ADR-066). Never throws for a source that fails: the run
 * goes on without a cover (`cover: null`). `llm` is the run's tracked model, for the alt text.
 */
export interface CoverImagePort {
  choose(
    input: {
      workflowId: string;
      title: string;
      keyword?: string;
      summary?: string;
      language: string;
    },
    context: { llm: LlmPort }
  ): Promise<{ cover: CoverImageRecord | null }>;
}
