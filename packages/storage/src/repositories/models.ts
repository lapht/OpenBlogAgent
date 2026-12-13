import type { Identifier } from "@openblog/types";

/**
 * `started -> running -> published | awaiting_approval | needs_review | failed`, or `duplicate`
 * when stopped by the duplicate policy. `awaiting_approval`: the article passed the quality gate
 * and waits for `approve`; `needs_review`: it failed the gate. A reviewer can close a stored article
 * as `rejected` (terminal) or send it back to the writer (`revise`, which runs the workflow again).
 * `interrupted`: a `started`/`running` run whose process died; it keeps its steps and can be resumed.
 * `discarded`: the autopilot gave up on the run (it kept failing the checks or kept failing); terminal.
 */
export type WorkflowStatus =
  | "started"
  | "running"
  | "published"
  | "awaiting_approval"
  | "needs_review"
  | "failed"
  | "duplicate"
  | "rejected"
  | "interrupted"
  | "discarded";

export type FinalWorkflowStatus = Extract<
  WorkflowStatus,
  "published" | "awaiting_approval" | "needs_review" | "failed"
>;

/** Where a stored article stands in the review flow. */
export type ArticleReviewState = "needs_review" | "approved" | "published" | "rejected";

export interface WorkflowRecord {
  id: Identifier;
  name: string;
  topic: string;
  topicNormalized: string;
  status: WorkflowStatus;
  isDuplicate: boolean;
  duplicateOfWorkflowId: Identifier | null;
  metadata: Record<string, unknown>;
  /** The stored settings version the run started with; null when none was stored (ADR-048). */
  settingsVersion?: number | null;
  errorMessage: string | null;
  errorCode: string | null;
  failedStep: string | null;
  startedAt: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TopicRecord {
  id: Identifier;
  normalizedTopic: string;
  firstTopic: string;
  firstWorkflowId: Identifier;
  hitCount: number;
  createdAt: string;
  lastSeenAt: string;
}

export type PromptType = "planner" | "writer";

export interface PromptRecord {
  id: Identifier;
  workflowId: Identifier;
  promptType: PromptType;
  content: string;
  createdAt: string;
}

export interface ArticleRecord {
  id: Identifier;
  workflowId: Identifier;
  topic: string;
  title: string | null;
  slug: string | null;
  category: string | null;
  tags: string[];
  articleMarkdown: string;
  editedMarkdown: string;
  seo: Record<string, unknown>;
  publishResult: Record<string, unknown> | null;
  publishRemoteId: string | null;
  publishRemoteUrl: string | null;
  publishRemoteStatus: string | null;
  reviewState: ArticleReviewState;
  /** Whether the quality gate passed; null when unknown (articles stored before the gate existed). */
  gatePassed: boolean | null;
  approvedBy: string | null;
  approvedAt: string | null;
  /** Why an article that failed the gate was approved anyway. */
  approvalOverrideReason: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A human decision on a stored article, with who made it and why. */
export interface WorkflowDecisionRecord {
  id: Identifier;
  workflowId: Identifier;
  action: WorkflowDecisionAction;
  actor: string;
  /** The rejection reason, or the feedback sent to the writer. */
  note: string;
  createdAt: string;
}

/** `resume`, `discard` (ADR-058) and `unpublish` (ADR-059) are taken by the autopilot only. */
export type WorkflowDecisionAction = "reject" | "revise" | "resume" | "discard" | "unpublish";

export type WorkflowStepStatus = "succeeded" | "failed";

export interface WorkflowStepRecord {
  id: Identifier;
  workflowId: Identifier;
  step: string;
  status: WorkflowStepStatus;
  /** 1 for the first execution of a step in a workflow, incremented on each retry. */
  attempt: number;
  output: unknown;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string;
  /** Provider usage of this execution; null for steps stored before usage was tracked. */
  usage: StepUsageRecord | null;
  /** Model the provider reported for this execution; null when none was recorded. */
  model: string | null;
  /** SHA-256 of the prompt this execution sent first; null when it made no call or predates the hash. */
  promptHash: string | null;
}

/** The editorial review a run stored with its `editorial_review` step. */
export interface StoredReview {
  overall: number;
  scores: Record<string, number>;
  rationale: string;
}

/** The claim check a run stored with its `fact_check` step (ADR-064). */
export interface StoredVerification {
  checkedAt: string;
  checked: number;
  sources: number;
  claims: StoredClaimRecord[];
  corrected: StoredClaimRecord[];
}

export interface StoredClaimRecord {
  claim: string;
  verdict: "supported" | "unsupported" | "contradicted";
  source: number | null;
  url: string | null;
  excerpt: string | null;
}

export interface StepUsageRecord {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
}

/** A run's cover image as reported (ADR-066): the stored step output without the file's path. */
export interface StoredCover {
  kind: "stock" | "generated";
  source: string;
  url: string | null;
  contentType: string | null;
  alt: string;
  title: string | null;
  pageUrl: string | null;
  creator: string | null;
  creatorUrl: string | null;
  license: string | null;
  licenseLabel: string | null;
  licenseUrl: string | null;
  site: string | null;
  siteUrl: string | null;
  model: string | null;
  query: string | null;
  prompt: string | null;
  relevance: number | null;
  costUsd: number;
  /** Whether a file is kept on the server for publishing. */
  stored: boolean;
}
