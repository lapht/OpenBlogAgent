import type { EnvironmentSource, EnvSchema } from "@openblog/config";
import {
  ARTICLE_GENERATION_WORKFLOW_NAME,
  createArticleGenerationWorkflow,
  type ArticleGenerationWorkflow,
  type LlmPort,
  type MemoryPort,
  type StoredRunArticle,
  type StoredRunDetails,
  type StoredWorkflowSummary
} from "@openblog/graph";
import { logger as defaultLogger, type ILogger } from "@openblog/logger";
import { createWebhookNotifier, type Notifier } from "@openblog/notify";
import {
  createProviderChain,
  OllamaProvider,
  ProviderError,
  type EmbeddingProvider,
  type TextGenerationProvider,
  OpenAICompatibleProvider,
  OpenRouterProvider
} from "@openblog/providers";
import {
  createPublishersFromConfig,
  DefaultPublisherManager,
  StaticCategoryProvider,
  StaticTagProvider,
  WordPressCategoryProvider,
  WordPressTagProvider,
  type ICategoryProvider,
  type IPublisher,
  type ITagProvider,
  type TaxonomyProviderConfig
} from "@openblog/publishers";
import { createSQLiteMemoryService, type SQLiteMemoryServiceHandle } from "@openblog/storage";

import {
  createPoliteFetcher,
  createSourceReader,
  tokenOverlap,
  type ContentFetcher
} from "@openblog/research";
import { createAutoSources } from "./auto-sources";
import { createContentFetcherFromConfig } from "./fetcher";
import { loadPromptOverrides } from "./prompts";
import { createConnectionTester, type ConnectionTester } from "./connections";
import { createResearchService, type ResearchService } from "./research";
import { createProfileService, type ProfileService } from "./profile";
import { createTopicSelector } from "./selection";
import { createSchedulerService, type SchedulerService } from "./scheduler";
import { createSettingsService, openSecrets, type SettingsService } from "./settings";
import { createEmbeddingProvider, createSemanticIndex, type SemanticIndex } from "./semantic";
import { createSitePostService, internalLinksMax, type SitePostService } from "./site-posts";
import { createCoverImageService } from "./cover-images";
import { createAccessService, type AccessService } from "./access";
import { createDryRunPublisher, trialWorkspace, type TrialResult } from "./trial";
import { loadStaticTaxonomy } from "./taxonomy";
import { createStatsService, trackerPixelUrl, type StatsService } from "./stats";

export { loadStaticTaxonomy, type StaticTaxonomy } from "./taxonomy";
export { createDryRunPublisher, type TrialResult } from "./trial";
export {
  articlesPerMonth,
  estimateArticleCost,
  fetchOpenRouterPrices,
  PRESETS,
  resolvePresets,
  type ModelPrice,
  type PresetEstimate,
  type PresetId,
  type PresetModels
} from "./presets";
export {
  AccessError,
  createAccessService,
  MIN_PASSWORD_LENGTH,
  type AccessErrorCode,
  type AccessService,
  type AccessStatus,
  type Session
} from "./access";
export {
  cosineSimilarity,
  createEmbeddingProvider,
  createSemanticIndex,
  type SemanticIndex
} from "./semantic";
export { createContentFetcherFromConfig } from "./fetcher";
export {
  ConnectionTestError,
  createConnectionTester,
  type ConnectionResult,
  type ConnectionTester
} from "./connections";
export {
  API_KEY_FILE,
  apiKeyPath,
  createApiKeySource,
  resolveApiKey,
  rotateApiKey,
  type ResolvedApiKey
} from "./api-key";
export { parseSecretsKey, SecretsKeyError } from "@openblog/storage";
export {
  loadSecretsKey,
  SECRETS_KEY_FILE,
  secretsKeyPath,
  type SecretStatus,
  type SecretsService
} from "./secrets";
export {
  createSettingsService,
  openSecrets,
  openSettings,
  resetSecrets,
  SettingsVersionNotFoundError,
  type SettingsService,
  type SettingsView
} from "./settings";
export {
  createResearchService,
  loadResearchSources,
  type CollectedCandidate,
  type CollectOutcome,
  type EnrichOutcome,
  type ResearchService
} from "./research";
export {
  createStatsService,
  groupWeights,
  pageKey,
  PIXEL_GIF,
  TRACKER_PATH_PREFIX,
  trackerPixelUrl,
  type ArticlePerformance,
  type PerformanceWeights,
  type StatsReport,
  type StatsService
} from "./stats";
export {
  createSearchConsoleClient,
  parseServiceAccount,
  SearchConsoleError,
  serviceAccountAssertion
} from "./search-console";
export {
  calendarActive,
  createPublishingCalendar,
  slotsBetween,
  weeklySlots,
  type CalendarView,
  type PublishingCalendar
} from "./calendar";
export { createAutoSources, MAX_ACTIVE_FEEDS, type AutoSources } from "./auto-sources";
export { createCoverImageService, imageGenerator, MAX_COVER_BYTES } from "./cover-images";
export {
  createSitePostService,
  internalLinksMax,
  SITE_SYNC_INTERVAL_HOURS,
  type SitePostService,
  type SiteSyncResult
} from "./site-posts";
export {
  chooseArticleType,
  createTopicSelector,
  MAX_SAME_TYPE,
  isTimely,
  pickBest,
  rotationRanks,
  shortlist,
  varietyFilter,
  type SelectionOutcome,
  type TopicSelector
} from "./selection";
export {
  createProfileService,
  PROFILE_REFRESH_DAYS,
  type ProfileService,
  type ProfileState,
  type ProfileView
} from "./profile";
export {
  inWindow,
  type LimitReason,
  type RunOnceOptions,
  type RunOnceOutcome,
  type SchedulerService
} from "./scheduler";
export {
  AUTOPILOT_ACTOR,
  AUTOPILOT_MAX_RESUMES,
  nextAutopilotAction,
  retryDelayMs,
  type AutopilotAction,
  type AutopilotEvent
} from "./autopilot";
export {
  BacklogError,
  type BacklogErrorCode,
  type CandidateRecord,
  type CandidateStatus
} from "@openblog/storage";
export {
  ResearchError,
  SourcesConfigError,
  type ResearchErrorCode,
  type SourceReport
} from "@openblog/research";

/** Adapters that replace the ones built from config (tests, embedding). */
export interface ApplicationOverrides {
  logger?: ILogger;
  llm?: LlmPort;
  /** Replaces the SQLite memory store. The caller owns its lifecycle. */
  memory?: MemoryPort;
  /** Replaces the publishers built from config. */
  publishers?: IPublisher[];
  categoryProvider?: ICategoryProvider;
  tagProvider?: ITagProvider;
  /** Replaces the safe content fetcher the research sources are read through (tests). */
  fetcher?: ContentFetcher;
  /** Pacing of the automatic sources' requests (tests: no wait). */
  politeFetcher?: { minIntervalMs?: number; sleep?: (ms: number) => Promise<void> };
  /** Timing of the autopilot's post-publish check (tests). */
  autopilotGuard?: { verifyDelaysMs?: number[]; sleep?: (ms: number) => Promise<void> };
  /** Replaces the webhook notifier built from `OPENBLOG_NOTIFY_*` (tests). */
  notifier?: Notifier;
  /** The clock research scoring and decisions use (tests). */
  clock?: () => Date;
  /**
   * Replaces the embeddings provider of `OPENBLOG_EMBEDDINGS_PROVIDER` (tests); `model` is the
   * model id the vectors are stored with. Used only when the setting is not `none`.
   */
  embeddings?: { provider: EmbeddingProvider; model: string };
  /** `fetch` for Google's token and Search Console APIs (tests). */
  statsHttp?: (url: string, init?: RequestInit) => Promise<Response>;
  /** `fetch` for the image APIs: Openverse, Pexels, Unsplash, Cloudflare (tests). */
  imageHttp?: (url: string, init?: RequestInit) => Promise<Response>;
  /**
   * The raw environment `config` was loaded from. With it, stored runtime settings apply and
   * environment variables lock their fields (ADR-048); without it, `config` is used as is.
   */
  environment?: EnvironmentSource;
}

export interface Application {
  workflow: ArticleGenerationWorkflow;
  /** The most recent stored runs, newest first. */
  listRuns(limit?: number): Promise<StoredWorkflowSummary[]>;
  /** One stored run with its steps; null if the id is unknown. */
  getRun(workflowId: string): Promise<StoredRunDetails | null>;
  /** Brief, stored article and latest quality gate result of a run; null if the id is unknown. */
  getRunArticle(workflowId: string): Promise<StoredRunArticle | null>;
  /** Connection tests against the active settings; they publish and create nothing (ADR-053). */
  readonly connections: ConnectionTester;
  /**
   * Marks runs abandoned by a dead process as `interrupted` so `resume` can pick them up.
   * Returns the ids; empty when the store cannot recover runs.
   */
  recoverStaleRuns(now?: Date): Promise<string[]>;
  /**
   * The topic backlog (collect, score, accept, drop). Absent when the store is not the SQLite
   * one, since candidates need a database.
   */
  research?: ResearchService;
  /** `schedule run-once`: the next unit of work, safe to call from cron. Absent without the SQLite store. */
  scheduler?: SchedulerService;
  /** The editorial profile built from the subjects (ADR-060). Absent without the SQLite store. */
  profile?: ProfileService;
  /**
   * Semantic duplicate detection (ADR-054). Absent with `OPENBLOG_EMBEDDINGS_PROVIDER=none` or
   * without the SQLite store.
   */
  semantic?: SemanticIndex;
  /**
   * The blog's live posts read from the default publisher, for internal links (ADR-065). Absent
   * without the SQLite store.
   */
  sitePosts?: SitePostService;
  /**
   * Statistics (ADR-068): the anonymous tracker and Search Console, and what they teach selection.
   * Absent without the SQLite store.
   */
  stats?: StatsService;
  /** Stored runtime settings; absent without `overrides.environment` or the SQLite store. */
  settings?: SettingsService;
  /** Dashboard access (setup code, password, sessions, learned hosts); absent without the SQLite store. */
  access?: AccessService;
  /**
   * Writes one article with the active settings on a throwaway copy of the database and a
   * publisher that publishes nothing (the wizard's last step, ADR-057). Leaves no trace.
   */
  trialArticle(input: { topic: string }): Promise<TrialResult>;
  /**
   * Picks up a new active settings version for `research`, `scheduler` and `info` (new runs do it
   * by themselves). Cheap when nothing changed; the server calls it before each request.
   */
  refresh(): Promise<void>;
  /** The effective configuration of the active settings version (environment, stored, defaults). */
  readonly config: EnvSchema;
  /** What was wired, for diagnostics. */
  info: {
    publisherIds: string[];
    taxonomyProvider: "static" | "wordpress" | "custom";
  };
  dispose(): Promise<void>;
}

/** Everything built from one settings snapshot: a run keeps the one it started with (ADR-048). */
interface Runtime {
  version: number | null;
  config: EnvSchema;
  workflow: ArticleGenerationWorkflow;
  connections: ConnectionTester;
  research?: ResearchService;
  scheduler?: SchedulerService;
  profile?: ProfileService;
  semantic?: SemanticIndex;
  sitePosts?: SitePostService;
  stats?: StatsService;
  info: Application["info"];
}

/** Shared by every runtime: the store and the caller's overrides. */
interface RuntimeContext {
  overrides: ApplicationOverrides;
  logger: ILogger;
  memory?: MemoryPort;
  memoryStore?: SQLiteMemoryServiceHandle;
}

async function buildRuntime(
  config: EnvSchema,
  version: number | null,
  { overrides, logger, memory, memoryStore }: RuntimeContext
): Promise<Runtime> {
  // Before anything is opened: an unusable override must stop the application here, not a run.
  const prompts = config.OPENBLOG_PROMPTS_DIR
    ? loadPromptOverrides(config.OPENBLOG_PROMPTS_DIR)
    : undefined;
  if (prompts) {
    logger.info("Prompt overrides loaded", {
      dir: config.OPENBLOG_PROMPTS_DIR,
      agents: Object.keys(prompts)
    });
  }

  const llm = overrides.llm ?? createLlm(config);

  const taxonomyConfig: TaxonomyProviderConfig = {
    allowCreate: config.OPENBLOG_TAXONOMY_ALLOW_CREATE,
    defaultCategory: config.OPENBLOG_TAXONOMY_DEFAULT_CATEGORY,
    maxTags: config.OPENBLOG_TAXONOMY_MAX_TAGS,
    cacheTtlSeconds: config.OPENBLOG_TAXONOMY_CACHE_TTL_SECONDS
  };

  // WordPress providers are built once and shared by the publisher and the classifier.
  const wordpressTaxonomy = config.OPENBLOG_WORDPRESS_ENDPOINT
    ? createWordPressTaxonomy(config, config.OPENBLOG_WORDPRESS_ENDPOINT, taxonomyConfig, logger)
    : undefined;

  const publishers =
    overrides.publishers ??
    createPublishersFromConfig(
      {
        markdown: {
          outputDir: config.OPENBLOG_OUTPUT_DIR,
          overwrite: config.OPENBLOG_MARKDOWN_OVERWRITE
        },
        wordpress: config.OPENBLOG_WORDPRESS_ENDPOINT
          ? {
              endpoint: config.OPENBLOG_WORDPRESS_ENDPOINT,
              username: config.OPENBLOG_WORDPRESS_USERNAME,
              applicationPassword: config.OPENBLOG_WORDPRESS_APPLICATION_PASSWORD,
              status: config.OPENBLOG_WORDPRESS_STATUS,
              onExisting: config.OPENBLOG_WORDPRESS_ON_EXISTING
            }
          : undefined,
        ghost: config.OPENBLOG_GHOST_ENDPOINT
          ? {
              endpoint: config.OPENBLOG_GHOST_ENDPOINT,
              apiKey: config.OPENBLOG_GHOST_ADMIN_API_KEY,
              status: config.OPENBLOG_GHOST_STATUS
            }
          : undefined,
        defaultPublisherId: config.OPENBLOG_DEFAULT_PUBLISHER,
        taxonomy: taxonomyConfig,
        wordpressTaxonomy
      },
      logger
    );

  let categoryProvider = overrides.categoryProvider;
  let tagProvider = overrides.tagProvider;
  let taxonomyProvider: Application["info"]["taxonomyProvider"] = "custom";

  if (!categoryProvider || !tagProvider) {
    if (config.OPENBLOG_TAXONOMY_PROVIDER === "wordpress" && wordpressTaxonomy) {
      categoryProvider ??= wordpressTaxonomy.categoryProvider;
      tagProvider ??= wordpressTaxonomy.tagProvider;
      taxonomyProvider = "wordpress";
    } else {
      const statics = await loadStaticTaxonomy(config);
      categoryProvider ??= new StaticCategoryProvider(
        statics.categories.map((name, index) => ({ id: index + 1, name })),
        config.OPENBLOG_TAXONOMY_DEFAULT_CATEGORY
      );
      tagProvider ??= new StaticTagProvider(
        statics.tags.map((name, index) => ({ id: index + 1, name })),
        config.OPENBLOG_TAXONOMY_MAX_TAGS
      );
      taxonomyProvider = "static";
    }
  }

  const categories = categoryProvider;
  const tags = tagProvider;

  // One safe fetcher serves both the source pages of a run and the research sources.
  const fetcher = overrides.fetcher ?? createContentFetcherFromConfig(config);

  const notifier =
    overrides.notifier ??
    (config.OPENBLOG_NOTIFY_WEBHOOK_URL
      ? createWebhookNotifier({
          url: config.OPENBLOG_NOTIFY_WEBHOOK_URL,
          events: config.OPENBLOG_NOTIFY_EVENTS,
          format: config.OPENBLOG_NOTIFY_FORMAT,
          baseUrl: config.OPENBLOG_NOTIFY_BASE_URL,
          logger
        })
      : undefined);

  const embeddings =
    memoryStore && config.OPENBLOG_EMBEDDINGS_PROVIDER !== "none"
      ? (overrides.embeddings ?? createEmbeddingProvider(config, logger))
      : undefined;
  const semantic =
    embeddings && memoryStore
      ? createSemanticIndex({
          ...embeddings,
          store: memoryStore.embeddings,
          threshold: config.OPENBLOG_DUPLICATE_SEMANTIC_THRESHOLD,
          logger
        })
      : undefined;

  const publisherManager = new DefaultPublisherManager(logger, publishers, {
    defaultPublisherId: config.OPENBLOG_DEFAULT_PUBLISHER
  });
  const defaultPublisher =
    publishers.find((publisher) => publisher.id === config.OPENBLOG_DEFAULT_PUBLISHER) ??
    publishers[0];

  const workflow = createArticleGenerationWorkflow({
    settingsVersion: version,
    // Unattended, a run's outcome is routine: only `published` is still told (ADR-059).
    notifier:
      notifier && config.OPENBLOG_AUTOPILOT
        ? {
            notify: (notification) =>
              notification.event === "published" ? notifier.notify(notification) : Promise.resolve()
          }
        : notifier,
    logger,
    llm,
    models: {
      planner: config.OPENBLOG_MODEL_PLANNER,
      writer: config.OPENBLOG_MODEL_WRITER,
      editor: config.OPENBLOG_MODEL_EDITOR,
      seo: config.OPENBLOG_MODEL_SEO,
      classification: config.OPENBLOG_MODEL_CLASSIFICATION,
      review: config.OPENBLOG_MODEL_REVIEW
    },
    publisher: publisherManager,
    taxonomy: {
      listCategories: async () => (await categories.list()).map((entry) => entry.name),
      listTags: async () => (await tags.list()).map((entry) => entry.name)
    },
    memory,
    prompts,
    internalLinks: {
      max: internalLinksMax(config),
      publisherId: config.OPENBLOG_DEFAULT_PUBLISHER,
      siteOrigin: siteOrigin(config),
      minSimilarity: config.OPENBLOG_INTERNAL_LINKS_MIN_SIMILARITY
    },
    sources: {
      reader: createSourceReader(fetcher),
      // Unattended, one unreadable page of several must not stop the article (ADR-064).
      allowPartial: config.OPENBLOG_SOURCES_ALLOW_PARTIAL || config.OPENBLOG_AUTOPILOT,
      maxCharsPerSource: config.OPENBLOG_SOURCES_MAX_CHARS_PER_SOURCE,
      maxCharsTotal: config.OPENBLOG_SOURCES_MAX_CHARS_TOTAL
    },
    defaultCategory: taxonomyConfig.defaultCategory,
    maxTags: taxonomyConfig.maxTags,
    allowDuplicates: config.OPENBLOG_ALLOW_DUPLICATES,
    semantic,
    coverImage: createCoverImageService({
      config,
      fetcher,
      semantic,
      publisherId: config.OPENBLOG_DEFAULT_PUBLISHER ?? defaultPublisher?.id,
      logger,
      http: overrides.imageHttp
    }),
    contentLanguage: config.OPENBLOG_CONTENT_LANGUAGE,
    briefDefaults: { audience: config.OPENBLOG_AUDIENCE, tone: config.OPENBLOG_TONE },
    publicationPolicy: config.OPENBLOG_PUBLICATION_POLICY,
    factCheck: { enabled: config.OPENBLOG_FACT_CHECK },
    finishing: {
      aiNote: config.OPENBLOG_AI_NOTE
        ? { ...(config.OPENBLOG_AI_NOTE_TEXT ? { text: config.OPENBLOG_AI_NOTE_TEXT } : {}) }
        : false,
      pixel: (workflowId) => trackerPixelUrl(config, workflowId)
    },
    review: {
      enabled: config.OPENBLOG_REVIEW_ENABLED,
      minScore: config.OPENBLOG_REVIEW_MIN_SCORE
    },
    budget: {
      maxTokens: config.OPENBLOG_MAX_TOKENS_PER_RUN,
      maxCostUsd: config.OPENBLOG_MAX_COST_PER_RUN
    },
    quality: {
      maxAttempts: config.OPENBLOG_QUALITY_MAX_ATTEMPTS,
      rules: {
        minWords: config.OPENBLOG_QUALITY_MIN_WORDS,
        maxWords: config.OPENBLOG_QUALITY_MAX_WORDS,
        minH2: config.OPENBLOG_QUALITY_MIN_H2,
        minOutlineCoverage: config.OPENBLOG_QUALITY_MIN_OUTLINE_COVERAGE,
        minEditRatio: config.OPENBLOG_QUALITY_MIN_EDIT_RATIO,
        maxEditRatio: config.OPENBLOG_QUALITY_MAX_EDIT_RATIO,
        minKeywordDensity: config.OPENBLOG_QUALITY_KEYWORD_MIN_DENSITY,
        maxKeywordDensity: config.OPENBLOG_QUALITY_KEYWORD_MAX_DENSITY
      }
    }
  });

  logger.info("Application created", {
    publishers: publishers.map((publisher) => publisher.id),
    defaultPublisherId: config.OPENBLOG_DEFAULT_PUBLISHER,
    taxonomyProvider,
    settingsVersion: version,
    embeddings: semantic?.model ?? "off"
  });

  const profile = memoryStore
    ? createProfileService({
        config,
        store: memoryStore.profiles,
        backlog: memoryStore.backlog,
        usage: memoryStore.scheduler,
        state: memoryStore.serverState,
        llm,
        logger,
        clock: overrides.clock
      })
    : undefined;
  const autoSources = memoryStore
    ? createAutoSources({
        store: memoryStore.sources,
        fetcher: createPoliteFetcher(fetcher, {
          userAgent: config.OPENBLOG_FETCH_USER_AGENT,
          // An injected fetcher is not the network: nothing to space out.
          ...(overrides.fetcher ? { minIntervalMs: 0 } : {}),
          ...overrides.politeFetcher
        }),
        state: memoryStore.serverState,
        language: config.OPENBLOG_CONTENT_LANGUAGE,
        semantic,
        logger,
        clock: overrides.clock ?? (() => new Date())
      })
    : undefined;

  const sitePublisherId = config.OPENBLOG_DEFAULT_PUBLISHER ?? defaultPublisher?.id;
  const sitePosts =
    memoryStore && sitePublisherId
      ? createSitePostService({
          publisherId: sitePublisherId,
          store: memoryStore.sitePosts,
          listLivePosts: () => publisherManager.listLivePosts({ publisherId: sitePublisherId }),
          logger,
          clock: overrides.clock
        })
      : undefined;

  const stats = memoryStore
    ? createStatsService({
        config,
        store: memoryStore.stats,
        state: memoryStore.serverState,
        covered: () => [
          ...memoryStore.backlog.listCovered().map((article) => article.title ?? article.topic),
          ...(["accepted", "used", "new"] as const).flatMap((status) =>
            memoryStore.backlog.list({ status, limit: 100 }).map((candidate) => candidate.title)
          )
        ],
        repeats: (query, covered) => covered.some((title) => tokenOverlap(query, title) >= 0.6),
        http: overrides.statsHttp,
        logger,
        clock: overrides.clock ?? (() => new Date())
      })
    : undefined;

  const research = memoryStore
    ? createResearchService({
        config,
        backlog: memoryStore.backlog,
        llm,
        fetcher,
        semantic,
        logger,
        clock: overrides.clock,
        recordUsage: (kind, usage) =>
          memoryStore.scheduler.recordModelUsage(kind, usage, overrides.clock?.()),
        profile,
        autoSources,
        state: memoryStore.serverState,
        managedSources: memoryStore.sources
      })
    : undefined;

  return {
    version,
    config,
    workflow,
    profile,
    connections: createConnectionTester({
      config,
      providers: createTextProviders(config),
      llm: overrides.llm,
      publishers,
      fetcher,
      notifier
    }),
    research,
    semantic,
    sitePosts,
    stats,
    scheduler:
      memoryStore && research
        ? createSchedulerService({
            config,
            store: memoryStore.scheduler,
            autopilotStore: memoryStore.autopilot,
            calendar: {
              store: memoryStore.calendar,
              canSchedule: () => publisherManager.canSchedule()
            },
            guard: {
              state: memoryStore.serverState,
              probes: {
                provider: () =>
                  llm.generate({
                    prompt: "Reply with the single word OK.",
                    maxTokens: 5,
                    temperature: 0
                  }),
                publisher: defaultPublisher?.checkConnection
                  ? () => defaultPublisher.checkConnection!()
                  : undefined
              },
              fetcher,
              unpublish: (slug) => publisherManager.unpublish(slug),
              ...overrides.autopilotGuard
            },
            research,
            profile,
            ...(sitePosts && internalLinksMax(config) > 0 ? { sitePosts } : {}),
            selector: createTopicSelector({
              config,
              research,
              backlog: memoryStore.backlog,
              profile,
              llm,
              semantic,
              logger,
              clock: overrides.clock ?? (() => new Date()),
              recordUsage: (kind, usage) =>
                memoryStore.scheduler.recordModelUsage(kind, usage, overrides.clock?.()),
              ...(stats ? { weights: () => stats.weights() } : {})
            }),
            ...(stats ? { stats } : {}),
            ...(autoSources && config.OPENBLOG_RESEARCH_AUTO_SOURCES
              ? {
                  findSources: (topic: string, have: string[], count: number) =>
                    autoSources.groundingPages(topic, count, have)
                }
              : {}),
            workflow,
            memory,
            logger,
            notifier,
            clock: overrides.clock
          })
        : undefined,
    info: { publisherIds: publishers.map((publisher) => publisher.id), taxonomyProvider }
  };
}

/**
 * The single place where adapters are built from validated config and wired into the workflow.
 *
 * With `overrides.environment` (the raw variables `config` was loaded from) and the SQLite store,
 * stored runtime settings apply (ADR-048): new runs use the active version, picked up without a
 * restart, and `resume`, `revise`, `approve` and `reject` use the version their run started with.
 * Without it, `config` is used as is.
 */
export async function createApplication(
  config: EnvSchema,
  overrides: ApplicationOverrides = {}
): Promise<Application> {
  const logger = overrides.logger ?? defaultLogger;

  // Before anything is opened: an unusable prompt override in the environment's configuration
  // stops here, not in a run (a stored one is checked when its runtime is built).
  if (config.OPENBLOG_PROMPTS_DIR) loadPromptOverrides(config.OPENBLOG_PROMPTS_DIR);

  const memoryStore = overrides.memory
    ? undefined
    : await createSQLiteMemoryService({ filePath: config.OPENBLOG_MEMORY_DB_PATH });
  const memory = overrides.memory ?? memoryStore?.memoryService;
  const context: RuntimeContext = { overrides, logger, memory, memoryStore };

  let settings: SettingsService | undefined;
  try {
    settings =
      memoryStore && overrides.environment
        ? createSettingsService({
            store: memoryStore.settings,
            environment: overrides.environment,
            // A missing or wrong secrets key stops the application here, not in a run.
            secrets: openSecrets(config, memoryStore.secrets, overrides.environment)
          })
        : undefined;
  } catch (error) {
    await memoryStore?.disconnect();
    throw error;
  }

  // One runtime per settings version in use; version null is the configuration given.
  const runtimes = new Map<number | null, Promise<Runtime>>();
  const runtimeFor = (version: number | null): Promise<Runtime> => {
    let runtime = runtimes.get(version);
    if (!runtime) {
      const snapshot = version === null || !settings ? config : settings.configFor(version);
      runtime = buildRuntime(snapshot, version, context);
      // A failed build (a stored setting naming a missing file, say) is retried next time.
      runtime.catch(() => runtimes.delete(version));
      runtimes.set(version, runtime);
    }
    return runtime;
  };

  let current: Runtime;
  try {
    current = await runtimeFor(settings?.activeVersion() ?? null);
  } catch (error) {
    await memoryStore?.disconnect();
    throw error;
  }

  /** Switches to the active stored version when it changed. Runs in progress keep theirs. */
  const refresh = async (): Promise<Runtime> => {
    const latest = settings?.activeVersion() ?? null;
    if (latest !== current.version) {
      current = await runtimeFor(latest);
    }
    return current;
  };

  /** The runtime a stored run started with, for the commands that continue it. */
  const runtimeOfRun = async (workflowId: string): Promise<Runtime> => {
    if (!settings) return current;
    const run = await memory?.getRunDetails?.(workflowId);
    return run ? runtimeFor(run.settingsVersion) : refresh();
  };

  const workflow: ArticleGenerationWorkflow = {
    name: ARTICLE_GENERATION_WORKFLOW_NAME,
    run: async (input) => (await refresh()).workflow.run(input),
    begin: async (input) => (await refresh()).workflow.begin(input),
    resume: async (workflowId, options) =>
      (await runtimeOfRun(workflowId)).workflow.resume(workflowId, options),
    approve: async (workflowId, input) =>
      (await runtimeOfRun(workflowId)).workflow.approve(workflowId, input),
    reject: async (workflowId, input) =>
      (await runtimeOfRun(workflowId)).workflow.reject(workflowId, input),
    revise: async (workflowId, input) =>
      (await runtimeOfRun(workflowId)).workflow.revise(workflowId, input),
    discard: async (workflowId, input) =>
      (await runtimeOfRun(workflowId)).workflow.discard(workflowId, input)
  };

  const access = memoryStore
    ? createAccessService({ store: memoryStore.serverState, clock: overrides.clock })
    : undefined;

  async function trialArticle({ topic }: { topic: string }): Promise<TrialResult> {
    if (!memoryStore) throw new Error("A trial article needs the SQLite store");
    const started = Date.now();
    const workspace = trialWorkspace();
    try {
      await memoryStore.backup(workspace.dbPath);
      const paths = {
        OPENBLOG_MEMORY_DB_PATH: workspace.dbPath,
        OPENBLOG_OUTPUT_DIR: `${workspace.dir}/articles`
      };
      const publisherId = current.config.OPENBLOG_DEFAULT_PUBLISHER ?? "markdown";
      const trial = await createApplication(
        { ...config, ...paths },
        {
          ...overrides,
          logger,
          environment: overrides.environment && { ...overrides.environment, ...paths },
          publishers: [createDryRunPublisher(publisherId)]
        }
      );
      try {
        const result = await trial.workflow.run({ topic, force: true }).catch((error: unknown) => ({
          status: "failed" as const,
          workflowId: undefined,
          error
        }));
        const article = result.workflowId ? await trial.getRunArticle(result.workflowId) : null;
        const run = result.workflowId ? await trial.getRun(result.workflowId) : null;
        const failure =
          "error" in result
            ? {
                code: (result.error as { code?: string }).code ?? "failed",
                message: result.error instanceof Error ? result.error.message : String(result.error)
              }
            : "failure" in result && result.failure && result.status !== "needs_review"
              ? { code: result.failure.code, message: result.failure.message }
              : undefined;
        const seo = article?.article?.seo ?? {};
        return {
          status: result.status,
          topic,
          title: article?.article?.title ?? null,
          markdown: article?.article?.markdown ?? null,
          metaDescription: typeof seo.metaDescription === "string" ? seo.metaDescription : null,
          category: article?.article?.category ?? null,
          tags: article?.article?.tags ?? [],
          violations: article?.quality?.violations ?? [],
          totalTokens: run?.totalTokens ?? 0,
          costUsd: run?.costUsd ?? 0,
          durationMs: Date.now() - started,
          ...(failure ? { error: failure } : {})
        };
      } finally {
        await trial.dispose();
      }
    } finally {
      workspace.cleanup();
    }
  }

  return {
    workflow,
    settings,
    access,
    trialArticle,
    async refresh(): Promise<void> {
      await refresh();
    },
    async listRuns(limit = 20): Promise<StoredWorkflowSummary[]> {
      return (await memory?.listWorkflows?.(limit)) ?? [];
    },
    async getRun(workflowId: string): Promise<StoredRunDetails | null> {
      return (await memory?.getRunDetails?.(workflowId)) ?? null;
    },
    async getRunArticle(workflowId: string): Promise<StoredRunArticle | null> {
      return (await memory?.getRunArticle?.(workflowId)) ?? null;
    },
    async recoverStaleRuns(now?: Date): Promise<string[]> {
      return (await memory?.recoverStaleRuns?.(config.OPENBLOG_RUN_STALE_AFTER_MINUTES, now)) ?? [];
    },
    get research() {
      return current.research;
    },
    get connections() {
      return current.connections;
    },
    get scheduler() {
      return current.scheduler;
    },
    get profile() {
      return current.profile;
    },
    get semantic() {
      return current.semantic;
    },
    get sitePosts() {
      return current.sitePosts;
    },
    get stats() {
      return current.stats;
    },
    get info() {
      return current.info;
    },
    get config() {
      return current.config;
    },
    async dispose(): Promise<void> {
      await memoryStore?.disconnect();
    }
  };
}

/** Address of the site articles are published to, from the endpoint of the default publisher. */
function siteOrigin(config: EnvSchema): string | undefined {
  const endpoints: Record<string, string | undefined> = {
    wordpress: config.OPENBLOG_WORDPRESS_ENDPOINT,
    ghost: config.OPENBLOG_GHOST_ENDPOINT
  };
  const configured = Object.entries(endpoints).filter(([, endpoint]) => endpoint);
  const chosen = config.OPENBLOG_DEFAULT_PUBLISHER
    ? endpoints[config.OPENBLOG_DEFAULT_PUBLISHER]
    : configured.length === 1
      ? configured[0]![1]
      : undefined;
  try {
    return chosen ? new URL(chosen).origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The providers of `OPENBLOG_PROVIDERS`, in order, that are configured (ADR-050). An unconfigured
 * one is a choice, not an outage, so it is skipped rather than tried and failed over: OpenRouter
 * without `OPENROUTER_API_KEY`, the OpenAI-compatible one without `OPENAI_COMPATIBLE_BASE_URL`.
 * Ollama needs nothing and is always available.
 */
export function createTextProviders(config: EnvSchema): TextGenerationProvider[] {
  const build: Record<
    (typeof config.OPENBLOG_PROVIDERS)[number],
    () => TextGenerationProvider | undefined
  > = {
    openrouter: () =>
      config.OPENROUTER_API_KEY
        ? new OpenRouterProvider({
            apiKey: config.OPENROUTER_API_KEY,
            model: config.OPENROUTER_MODEL,
            siteUrl: config.OPENROUTER_SITE_URL,
            siteName: config.OPENROUTER_SITE_NAME
          })
        : undefined,
    "openai-compatible": () =>
      config.OPENAI_COMPATIBLE_BASE_URL
        ? new OpenAICompatibleProvider({
            baseUrl: config.OPENAI_COMPATIBLE_BASE_URL,
            apiKey: config.OPENAI_COMPATIBLE_API_KEY,
            model: config.OPENAI_COMPATIBLE_MODEL,
            embeddingModel: config.OPENAI_COMPATIBLE_EMBEDDING_MODEL,
            headers: config.OPENAI_COMPATIBLE_HEADERS
          })
        : undefined,
    ollama: () =>
      new OllamaProvider({ baseUrl: config.OLLAMA_BASE_URL, model: config.OLLAMA_MODEL })
  };
  return config.OPENBLOG_PROVIDERS.map((id) => build[id]()).filter(
    (provider): provider is TextGenerationProvider => provider !== undefined
  );
}

function createLlm(config: EnvSchema): LlmPort {
  const providers = createTextProviders(config);
  if (providers.length === 0) {
    // Commands that never generate (list, settings, secrets) must still work, so this fails per call.
    const message = `No LLM provider is configured: OPENBLOG_PROVIDERS=${config.OPENBLOG_PROVIDERS.join(",")} lists none that is set up (set OPENROUTER_API_KEY or OPENAI_COMPATIBLE_BASE_URL, or add ollama)`;
    return {
      id: "none",
      generate: () =>
        Promise.reject(
          new ProviderError({ kind: "auth", message, provider: "none", retryable: false })
        )
    };
  }
  return createProviderChain(providers);
}

function createWordPressTaxonomy(
  config: EnvSchema,
  endpoint: string,
  taxonomyConfig: TaxonomyProviderConfig,
  logger: ILogger
): { categoryProvider: ICategoryProvider; tagProvider: ITagProvider } {
  const options = {
    endpoint,
    username: config.OPENBLOG_WORDPRESS_USERNAME,
    applicationPassword: config.OPENBLOG_WORDPRESS_APPLICATION_PASSWORD,
    logger,
    config: taxonomyConfig
  };

  return {
    categoryProvider: new WordPressCategoryProvider(options),
    tagProvider: new WordPressTagProvider(options)
  };
}
