export * from "./classification/agent";
export * from "./structured-output";
export * from "./quality";
export * from "./planner/agent";
export * from "./writer/agent";
export * from "./prompts/overrides";
export * from "./article-types";
export { referencesHeading, type SourceNote } from "./prompts/sources";
export { urlIdentity } from "./quality/validate-article";
export * from "./review/agent";

// Re-export agent factories for convenience
export {
  createEditorAgent,
  type EditorAgent,
  type EditorAgentInput,
  type EditorOutput,
  editorOutputSchema
} from "./editor/agent";
export {
  createSeoAgent,
  type SeoAgent,
  type SeoAgentInput,
  type SeoOutput,
  seoOutputSchema
} from "./seo/agent";
export {
  createResearchAgent,
  topicIdeaSchema,
  type ResearchAgent,
  type TopicIdea,
  type TopicIdeaInput
} from "./research/agent";
export {
  selectRelatedArticles,
  type InternalLink,
  type PublishedArticle,
  type RelatedQuery,
  relatedArticleText,
  relatedQueryText,
  type RelatedRanking
} from "./links/related";
export {
  checkProfile,
  createProfileAgent,
  type ProfileAgent,
  type ProfileAgentInput
} from "./profile/agent";
export {
  checkGapTopics,
  createGapAgent,
  gapTopicsSchema,
  type GapAgent,
  type GapAgentInput,
  type GapTopic
} from "./gap/agent";
export {
  createSelectionAgent,
  selectionJudgmentsSchema,
  type SelectionAgent,
  type SelectionAgentInput,
  type TopicJudgment
} from "./selection/agent";
export {
  CLAIM_VERDICTS,
  confirmEvidence,
  createFactCheckAgent,
  factCheckReplySchema,
  MAX_CLAIMS,
  type CheckedClaim,
  type ClaimVerdict,
  type FactCheckAgent,
  type FactCheckInput
} from "./factcheck/agent";
export {
  coverBriefSchema,
  createCoverAgent,
  type CoverAgent,
  type CoverBrief
} from "./cover/agent";
export { buildCoverAltPrompt, buildCoverBriefPrompt } from "./prompts/cover";
export {
  coverCredit,
  finishArticle,
  FINISH_MARKER,
  linkCitations,
  stripFinishing,
  type CoverCredit,
  type FinishOptions,
  type VerificationSummary
} from "./finishing/render";
