import { randomUUID } from "node:crypto";

import { normalizeTopic, type Identifier } from "@openblog/types";

import {
  ArticleRepository,
  DecisionRepository,
  PromptRepository,
  StepRepository,
  TopicRepository,
  WorkflowRepository
} from "../repositories";
import type { SitePostStore } from "../site";
import type {
  FinalWorkflowStatus,
  StepUsageRecord,
  StoredReview,
  StoredCover,
  StoredVerification,
  WorkflowStepRecord
} from "../repositories/models";

export interface WorkflowStartParams {
  workflowName: string;
  topic: string;
  metadata?: Record<string, unknown>;
  /** The settings version the run starts with (ADR-048). */
  settingsVersion?: number | null;
}

export interface WorkflowStartResult {
  workflowId: Identifier;
  isDuplicate: boolean;
  duplicateOfWorkflowId: Identifier | null;
}

export interface SavePromptParams {
  workflowId: Identifier;
  promptType: "planner" | "writer";
  content: string;
}

export interface FinishWorkflowParams {
  workflowId: Identifier;
  status: FinalWorkflowStatus;
  topic: string;
  article: string;
  editedText: string;
  seoOutput: Record<string, unknown>;
  category: string;
  tags: string[];
  publishResult?: Record<string, unknown>;
  /** Whether the quality gate passed. Defaults to true for a published or awaiting run, else unknown. */
  gatePassed?: boolean;
  failedStep?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface BeginApprovalParams {
  workflowId: Identifier;
  approvedBy: string;
  overrideReason?: string;
}

export interface DecisionParams {
  workflowId: Identifier;
  actor: string;
  /** The rejection reason, or the feedback for the writer. */
  note: string;
}

export interface CompleteApprovalParams {
  workflowId: Identifier;
  publishResult: Record<string, unknown> & { success?: boolean };
}

export interface MarkDuplicateParams {
  workflowId: Identifier;
  /** The stored run this one duplicates; `null` when the duplicate is a remote post. */
  duplicateOfWorkflowId: Identifier | null;
  failedStep: string;
  errorCode: string;
  errorMessage: string;
}

export interface FailWorkflowParams {
  workflowId: Identifier;
  errorMessage: string;
  failedStep?: string;
  errorCode?: string;
}

export interface RecordStepParams {
  workflowId: Identifier;
  step: string;
  status: "succeeded" | "failed";
  output?: unknown;
  errorCode?: string;
  errorMessage?: string;
  startedAt: string;
  completedAt: string;
  usage?: StepUsageRecord;
  model?: string;
  promptHash?: string;
}

/** Runs `fn` atomically: every write inside commits together or not at all. */
export type RunInTransaction = <T>(fn: () => T) => T;

/** Pulls remote identifiers out of the publisher's free-form metadata, when it reports them. */
function publishRemote(publishResult: Record<string, unknown> | undefined) {
  const metadata = (publishResult?.metadata ?? {}) as Record<string, unknown>;
  const text = (value: unknown) =>
    typeof value === "string" || typeof value === "number" ? String(value) : null;

  return {
    id: text(metadata.id ?? metadata.remoteId),
    url: text(metadata.url ?? metadata.link ?? publishResult?.outputPath),
    status: text(metadata.status)
  };
}

export class MemoryService {
  constructor(
    private readonly workflowRepository: WorkflowRepository,
    private readonly topicRepository: TopicRepository,
    private readonly promptRepository: PromptRepository,
    private readonly articleRepository: ArticleRepository,
    private readonly stepRepository: StepRepository,
    private readonly runInTransaction: RunInTransaction,
    private readonly decisionRepository: DecisionRepository,
    private readonly sitePosts?: SitePostStore
  ) {}

  static normalizeTopic(topic: string): string {
    return normalizeTopic(topic);
  }

  async beginWorkflow(params: WorkflowStartParams): Promise<WorkflowStartResult> {
    return this.runInTransaction(() => {
      const now = new Date().toISOString();
      const normalizedTopic = MemoryService.normalizeTopic(params.topic);
      const existingTopic = this.topicRepository.getByNormalizedTopic(normalizedTopic);
      // Only a run that actually published counts as the original; failed runs can be retried.
      const original = this.workflowRepository.findFirstPublishedByTopic(normalizedTopic);
      const workflowId = randomUUID();

      this.workflowRepository.save({
        id: workflowId,
        name: params.workflowName,
        topic: params.topic,
        topicNormalized: normalizedTopic,
        status: "started",
        isDuplicate: Boolean(original),
        duplicateOfWorkflowId: original?.id ?? null,
        metadata: params.metadata ?? {},
        settingsVersion: params.settingsVersion ?? null,
        errorMessage: null,
        errorCode: null,
        failedStep: null,
        startedAt: now,
        completedAt: null,
        createdAt: now,
        updatedAt: now
      });

      if (existingTopic) {
        this.topicRepository.save({
          ...existingTopic,
          hitCount: existingTopic.hitCount + 1,
          lastSeenAt: now
        });
      } else {
        this.topicRepository.save({
          id: randomUUID(),
          normalizedTopic,
          firstTopic: params.topic,
          firstWorkflowId: workflowId,
          hitCount: 1,
          createdAt: now,
          lastSeenAt: now
        });
      }

      return {
        workflowId,
        isDuplicate: Boolean(original),
        duplicateOfWorkflowId: original?.id ?? null
      };
    });
  }

  async savePrompt(params: SavePromptParams): Promise<void> {
    this.promptRepository.save({
      id: randomUUID(),
      workflowId: params.workflowId,
      promptType: params.promptType,
      content: params.content,
      createdAt: new Date().toISOString()
    });
  }

  async markRunning(workflowId: Identifier): Promise<void> {
    this.workflowRepository.updateStatus(workflowId, "running", null, null);
  }

  /**
   * Moves `started`/`running` runs without activity for `staleAfterMinutes` to `interrupted`,
   * keeping their steps so `resume` can continue them. Returns the ids it changed.
   */
  async recoverStaleRuns(staleAfterMinutes: number, now: Date = new Date()): Promise<string[]> {
    return this.runInTransaction(() => {
      const cutoff = new Date(now.getTime() - staleAfterMinutes * 60_000).toISOString();
      const ids = this.workflowRepository.findStaleActive(cutoff);
      for (const id of ids) {
        this.workflowRepository.updateStatus(
          id,
          "interrupted",
          null,
          `No activity since ${cutoff}; the process running it is presumed dead`
        );
      }
      return ids;
    });
  }

  /** Records the final status and keeps the generated content, also when publishing failed. */
  async finishWorkflow(params: FinishWorkflowParams): Promise<void> {
    this.runInTransaction(() => {
      const now = new Date().toISOString();
      const remote = publishRemote(params.publishResult);

      this.workflowRepository.updateStatus(
        params.workflowId,
        params.status,
        now,
        params.errorMessage ?? null,
        { errorCode: params.errorCode, failedStep: params.failedStep }
      );

      this.articleRepository.save({
        id: randomUUID(),
        workflowId: params.workflowId,
        topic: params.topic,
        title: typeof params.seoOutput.title === "string" ? params.seoOutput.title : null,
        slug: typeof params.seoOutput.slug === "string" ? params.seoOutput.slug : null,
        category: params.category,
        tags: params.tags,
        articleMarkdown: params.article,
        editedMarkdown: params.editedText,
        seo: params.seoOutput,
        publishResult: params.publishResult ?? null,
        publishRemoteId: remote.id,
        publishRemoteUrl: remote.url,
        publishRemoteStatus: remote.status,
        reviewState: params.status === "published" ? "published" : "needs_review",
        gatePassed:
          params.gatePassed ??
          (params.status === "published" || params.status === "awaiting_approval" ? true : null),
        approvedBy: null,
        approvedAt: null,
        approvalOverrideReason: null,
        createdAt: now,
        updatedAt: now
      });
    });
  }

  /** The stored article of a run with the status of that run, or null if there is none. */
  async loadArticle(workflowId: Identifier) {
    const workflow = this.workflowRepository.getById(workflowId);
    const article = this.articleRepository.getByWorkflowId(workflowId);
    return workflow && article ? { workflowStatus: workflow.status, article } : null;
  }

  /** Records who approved the article and when, before it is sent to the publisher. */
  async beginApproval(params: BeginApprovalParams): Promise<void> {
    this.articleRepository.markApproved(params.workflowId, {
      approvedBy: params.approvedBy,
      approvedAt: new Date().toISOString(),
      overrideReason: params.overrideReason ?? null
    });
  }

  /** Closes a stored article as rejected (terminal) and records who rejected it and why. */
  async rejectWorkflow(params: DecisionParams): Promise<void> {
    this.runInTransaction(() => {
      const now = new Date().toISOString();
      this.decisionRepository.append({
        id: randomUUID(),
        workflowId: params.workflowId,
        action: "reject",
        actor: params.actor,
        note: params.note,
        createdAt: now
      });
      this.workflowRepository.updateStatus(params.workflowId, "rejected", now, null);
      this.articleRepository.markRejected(params.workflowId);
    });
  }

  /**
   * Closes a run the autopilot gave up on as `discarded` (terminal), with the reason; its stored
   * article, if any, can no longer be approved.
   */
  async discardWorkflow(params: DecisionParams): Promise<void> {
    this.runInTransaction(() => {
      const now = new Date().toISOString();
      this.decisionRepository.append({
        id: randomUUID(),
        workflowId: params.workflowId,
        action: "discard",
        actor: params.actor,
        note: params.note,
        createdAt: now
      });
      this.workflowRepository.updateStatus(params.workflowId, "discarded", now, params.note);
      this.articleRepository.markRejected(params.workflowId);
    });
  }

  /**
   * A published run whose post failed the post-publish check and was set back to draft: it waits
   * for `approve` again (`awaiting_approval`), with the reason recorded (ADR-059).
   */
  async revertPublication(params: DecisionParams): Promise<void> {
    this.runInTransaction(() => {
      const now = new Date().toISOString();
      this.decisionRepository.append({
        id: randomUUID(),
        workflowId: params.workflowId,
        action: "unpublish",
        actor: params.actor,
        note: params.note,
        createdAt: now
      });
      this.workflowRepository.updateStatus(
        params.workflowId,
        "awaiting_approval",
        now,
        params.note,
        {
          errorCode: "post_publish_check_failed",
          failedStep: "verify"
        }
      );
      this.articleRepository.markUnpublished(params.workflowId);
    });
  }

  /** Records that a failed or interrupted run is being resumed by the autopilot, and why. */
  async recordResume(params: DecisionParams): Promise<void> {
    this.decisionRepository.append({
      id: randomUUID(),
      workflowId: params.workflowId,
      action: "resume",
      actor: params.actor,
      note: params.note,
      createdAt: new Date().toISOString()
    });
  }

  /** Records that a reviewer sent the article back to the writer, with their feedback. */
  async recordRevision(params: DecisionParams): Promise<void> {
    this.decisionRepository.append({
      id: randomUUID(),
      workflowId: params.workflowId,
      action: "revise",
      actor: params.actor,
      note: params.note,
      createdAt: new Date().toISOString()
    });
  }

  /** Stores the publish that followed an approval; the article and run become published only on success. */
  async completeApproval(params: CompleteApprovalParams): Promise<void> {
    this.runInTransaction(() => {
      const published = params.publishResult.success === true;
      this.articleRepository.recordApprovalPublish(params.workflowId, {
        published,
        publishResult: params.publishResult,
        remote: publishRemote(params.publishResult)
      });
      if (published) {
        this.workflowRepository.updateStatus(
          params.workflowId,
          "published",
          new Date().toISOString(),
          null
        );
      }
    });
  }

  /** Stores one execution of a workflow step with its output (or error). */
  async recordStep(params: RecordStepParams): Promise<void> {
    this.stepRepository.append({
      id: randomUUID(),
      workflowId: params.workflowId,
      step: params.step,
      status: params.status,
      output: params.output,
      errorCode: params.errorCode ?? null,
      errorMessage: params.errorMessage ?? null,
      startedAt: params.startedAt,
      completedAt: params.completedAt,
      usage: params.usage ?? null,
      model: params.model ?? null,
      promptHash: params.promptHash ?? null
    });
  }

  async loadWorkflow(workflowId: Identifier) {
    const workflow = this.workflowRepository.getById(workflowId);
    if (!workflow) {
      return null;
    }
    return {
      topic: workflow.topic,
      status: workflow.status,
      metadata: workflow.metadata,
      steps: this.stepRepository.getByWorkflowId(workflowId).map((record) => ({
        ...record,
        usage: record.usage ?? undefined,
        model: record.model ?? undefined,
        promptHash: record.promptHash ?? undefined
      }))
    };
  }

  /** The most recent runs, newest first, as `list` shows them. */
  async listWorkflows(limit = 20) {
    const workflows = this.workflowRepository.listRecent(limit);
    const totals = this.stepRepository.totalsByWorkflow(workflows.map((workflow) => workflow.id));
    const reviews = this.stepRepository.latestOutputs(
      workflows.map((workflow) => workflow.id),
      "editorial_review"
    );
    const models = this.stepRepository.latestModels(workflows.map((workflow) => workflow.id));
    return workflows.map((workflow) => ({
      workflowId: workflow.id,
      topic: workflow.topic,
      status: workflow.status,
      failedStep: workflow.failedStep,
      errorCode: workflow.errorCode,
      createdAt: workflow.createdAt,
      settingsVersion: workflow.settingsVersion ?? null,
      totalTokens: totals.get(workflow.id)?.totalTokens ?? 0,
      costUsd: totals.get(workflow.id)?.costUsd ?? 0,
      review: (reviews.get(workflow.id) as { review?: StoredReview } | undefined)?.review ?? null,
      models: models.get(workflow.id) ?? {},
      articleType: articleTypeOf(workflow.metadata)
    }));
  }

  /** One run with its steps (outputs left out), totals and review, or null if the id is unknown. */
  async getRunDetails(workflowId: Identifier) {
    const workflow = this.workflowRepository.getById(workflowId);
    if (!workflow) {
      return null;
    }
    const steps = this.stepRepository.getByWorkflowId(workflowId);
    const review = this.stepRepository
      .latestOutputs([workflowId], "editorial_review")
      .get(workflowId);
    return {
      workflowId: workflow.id,
      topic: workflow.topic,
      status: workflow.status,
      failedStep: workflow.failedStep,
      errorCode: workflow.errorCode,
      errorMessage: workflow.errorMessage,
      createdAt: workflow.createdAt,
      completedAt: workflow.completedAt,
      settingsVersion: workflow.settingsVersion ?? null,
      totalTokens: steps.reduce((sum, record) => sum + (record.usage?.totalTokens ?? 0), 0),
      costUsd: steps.reduce((sum, record) => sum + (record.usage?.costUsd ?? 0), 0),
      review: (review as { review?: StoredReview } | undefined)?.review ?? null,
      models: this.stepRepository.latestModels([workflowId]).get(workflowId) ?? {},
      articleType: articleTypeOf(workflow.metadata),
      decisions: this.decisionRepository.getByWorkflowId(workflowId).map((decision) => ({
        action: decision.action,
        actor: decision.actor,
        note: decision.note,
        createdAt: decision.createdAt
      })),
      steps: steps.map((record) => ({
        step: record.step,
        status: record.status,
        attempt: record.attempt,
        errorCode: record.errorCode,
        errorMessage: record.errorMessage,
        startedAt: record.startedAt,
        completedAt: record.completedAt,
        usage: record.usage,
        model: record.model,
        promptHash: record.promptHash
      }))
    };
  }

  /** Brief, stored article and latest quality gate result of a run, or null if the id is unknown. */
  async getRunArticle(workflowId: Identifier) {
    const workflow = this.workflowRepository.getById(workflowId);
    if (!workflow) {
      return null;
    }
    const article = this.articleRepository.getByWorkflowId(workflowId);
    const quality = this.stepRepository.latestOutputs([workflowId], "quality").get(workflowId) as
      { qualityPassed?: boolean; qualityViolations?: Array<Record<string, unknown>> } | undefined;
    const brief = workflow.metadata?.brief;
    const factCheck = this.stepRepository
      .latestOutputs([workflowId], "fact_check")
      .get(workflowId) as { verification?: StoredVerification } | undefined;
    const coverStep = this.stepRepository
      .latestOutputs([workflowId], "cover_image")
      .get(workflowId) as
      { cover?: (Record<string, unknown> & { file?: unknown }) | null } | undefined;
    const { file, ...cover } = coverStep?.cover ?? {};
    return {
      workflowId: workflow.id,
      status: workflow.status,
      brief: brief && typeof brief === "object" ? (brief as Record<string, unknown>) : null,
      article: article
        ? {
            title: article.title,
            slug: article.slug,
            category: article.category,
            tags: article.tags,
            markdown: article.editedMarkdown,
            seo: article.seo,
            reviewState: article.reviewState,
            gatePassed: article.gatePassed
          }
        : null,
      quality:
        quality && typeof quality.qualityPassed === "boolean"
          ? {
              passed: quality.qualityPassed,
              violations: (quality.qualityViolations ?? []).map((violation) => ({
                code: String(violation.code),
                severity: String(violation.severity),
                message: String(violation.message)
              }))
            }
          : null,
      verification: factCheck?.verification ?? null,
      // The cover's metadata, not the path of the file kept on the server.
      cover: coverStep?.cover
        ? ({ ...cover, stored: typeof file === "string" } as unknown as StoredCover)
        : null
    };
  }

  async getSteps(workflowId: Identifier): Promise<WorkflowStepRecord[]> {
    return this.stepRepository.getByWorkflowId(workflowId);
  }

  /** Ends a run stopped by the duplicate policy and records what it duplicates. */
  async markDuplicate(params: MarkDuplicateParams): Promise<void> {
    this.runInTransaction(() => {
      this.workflowRepository.updateStatus(
        params.workflowId,
        "duplicate",
        new Date().toISOString(),
        params.errorMessage,
        { errorCode: params.errorCode, failedStep: params.failedStep }
      );
      this.workflowRepository.markDuplicate(params.workflowId, params.duplicateOfWorkflowId);
    });
  }

  /**
   * Live articles with a public address, newest first, for internal linking: those of the runs,
   * then the blog's other live posts read from the publisher (ADR-065), without the same address
   * twice. A post read from the blog has no run (`workflowId` null).
   */
  async listPublishedArticles(
    options: { publisherId?: string; limit?: number } = {}
  ): Promise<PublishedArticleRecord[]> {
    const limit = options.limit ?? 500;
    const runs: PublishedArticleRecord[] = this.articleRepository
      .listPublished({ publisherId: options.publisherId, limit })
      .map((article) => ({ ...article, source: "run" as const }));
    if (!this.sitePosts) return runs;
    const seen = new Set(runs.map((article) => addressKey(article.url)));
    const posts: PublishedArticleRecord[] = [];
    for (const post of this.sitePosts.list({ publisherId: options.publisherId, limit: 1000 })) {
      const key = addressKey(post.url);
      if (seen.has(key)) continue;
      seen.add(key);
      posts.push({
        workflowId: null,
        title: post.title,
        slug: post.slug,
        category: null,
        tags: [],
        url: post.url,
        summary: post.excerpt,
        source: "site"
      });
    }
    return [...runs, ...posts];
  }

  /** A published or parked article of another run with this slug or title. */
  async findDuplicateArticle(params: {
    workflowId: Identifier;
    slug: string;
    title: string;
  }): Promise<{ workflowId: Identifier; matchedOn: "slug" | "title" } | null> {
    return this.articleRepository.findDuplicate({
      slug: params.slug,
      title: params.title,
      excludeWorkflowId: params.workflowId
    });
  }

  async failWorkflow(params: FailWorkflowParams): Promise<void> {
    this.workflowRepository.updateStatus(
      params.workflowId,
      "failed",
      new Date().toISOString(),
      params.errorMessage,
      { errorCode: params.errorCode, failedStep: params.failedStep }
    );
  }
}

/** A live article that can be linked to: one of a run, or a post read from the blog. */
export interface PublishedArticleRecord {
  workflowId: Identifier | null;
  title: string;
  slug: string | null;
  category: string | null;
  tags: string[];
  url: string;
  summary: string | null;
  source: "run" | "site";
}

/** The same page whatever the scheme, `www.`, query or trailing slash. */
function addressKey(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.replace(/^www\./, "").toLowerCase()}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return url;
  }
}

/** The article type of the brief a run was started with (ADR-063); null when it has none. */
function articleTypeOf(metadata: Record<string, unknown>): string | null {
  const brief = metadata.brief as { articleType?: unknown } | undefined;
  return typeof brief?.articleType === "string" ? brief.articleType : null;
}
