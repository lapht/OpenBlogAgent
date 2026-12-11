import { createHash } from "node:crypto";

import { createProfileAgent } from "@openblog/agents";
import type { EnvSchema } from "@openblog/config";
import type { LlmPort } from "@openblog/graph";
import type { ILogger } from "@openblog/logger";
import type {
  ProfileRecord,
  ProfileStore,
  SchedulerStore,
  ServerStateStore,
  TopicBacklogStore
} from "@openblog/storage";
import { foldText, parseSubjects } from "@openblog/types";

/** A profile older than this is rebuilt, so it follows what the blog published since (ADR-060). */
export const PROFILE_REFRESH_DAYS = 30;
/** After a failed build, the same settings are not tried again for this long. */
export const PROFILE_RETRY_AFTER_MS = 6 * 3_600_000;
/** Published titles shown to the model. */
const PUBLISHED_TITLES = 30;
const FAILURE_KEY = "profile.failure";
const DAY_MS = 86_400_000;

/** Why the stored profile is not the one the settings call for. */
export type ProfileState = "current" | "no_subjects" | "missing" | "settings_changed" | "expired";

export interface ProfileView {
  /** The profile in use; null until the first one is built. */
  record: ProfileRecord | null;
  state: ProfileState;
  subjects: string[];
  excluded: string[];
  language: string;
  /** The last build that failed for the current settings, if it is the latest attempt. */
  lastFailure: { at: string; error: string } | null;
}

/** The editorial profile: what the blog covers, built by the model from the subjects (ADR-060). */
export interface ProfileService {
  view(): ProfileView;
  /**
   * The profile for the current settings, built first when it is missing, when the subjects,
   * language, audience or tone changed, or when it is older than `PROFILE_REFRESH_DAYS`. Null
   * without subjects, or when building failed and no profile of these settings exists. Never throws.
   */
  ensure(): Promise<ProfileRecord | null>;
  /** Builds a new version now, whatever the state. Throws when the model fails. */
  regenerate(): Promise<ProfileRecord>;
  history(limit?: number): ProfileRecord[];
}

export interface ProfileServiceOptions {
  config: EnvSchema;
  store: ProfileStore;
  backlog: TopicBacklogStore;
  usage: SchedulerStore;
  state: ServerStateStore;
  llm: LlmPort;
  logger: ILogger;
  clock?: () => Date;
}

export function createProfileService(options: ProfileServiceOptions): ProfileService {
  const { config, store, logger } = options;
  const clock = options.clock ?? (() => new Date());
  const subjects = parseSubjects(config.OPENBLOG_SUBJECTS);
  const excluded = parseSubjects(config.OPENBLOG_EXCLUDED_SUBJECTS);
  const language = config.OPENBLOG_CONTENT_LANGUAGE;
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        subjects: subjects.map(foldText),
        excluded: excluded.map(foldText).sort(),
        language,
        audience: config.OPENBLOG_AUDIENCE?.trim() ?? "",
        tone: config.OPENBLOG_TONE?.trim() ?? ""
      })
    )
    .digest("hex");

  function stateOf(record: ProfileRecord | null): ProfileState {
    if (subjects.length === 0) return "no_subjects";
    if (!record) return "missing";
    if (record.fingerprint !== fingerprint) return "settings_changed";
    if (clock().getTime() - Date.parse(record.createdAt) >= PROFILE_REFRESH_DAYS * DAY_MS) {
      return "expired";
    }
    return "current";
  }

  function lastFailure(): ProfileView["lastFailure"] {
    const failure = options.state.get<{ fingerprint: string; at: string; error: string }>(
      FAILURE_KEY
    );
    return failure && failure.fingerprint === fingerprint
      ? { at: failure.at, error: failure.error }
      : null;
  }

  async function build(reason: string): Promise<ProfileRecord> {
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
    const published = options.backlog
      .listCovered()
      .reverse()
      .slice(0, PUBLISHED_TITLES)
      .map((article) => article.title ?? article.topic);
    try {
      const profile = await createProfileAgent(metered).run({
        subjects,
        excluded,
        language,
        audience: config.OPENBLOG_AUDIENCE,
        tone: config.OPENBLOG_TONE,
        published
      });
      const record = store.save({ profile, fingerprint, model, usage, reason }, clock());
      options.state.delete(FAILURE_KEY);
      logger.info("Editorial profile built", {
        version: record.version,
        reason,
        subjects: subjects.length
      });
      return record;
    } catch (error) {
      options.state.set(
        FAILURE_KEY,
        {
          fingerprint,
          at: clock().toISOString(),
          error: error instanceof Error ? error.message : String(error)
        },
        clock()
      );
      throw error;
    } finally {
      options.usage.recordModelUsage("profile", usage, clock());
    }
  }

  return {
    view() {
      const record = store.latest();
      return {
        record,
        state: stateOf(record),
        subjects,
        excluded,
        language,
        lastFailure: lastFailure()
      };
    },

    async ensure() {
      const record = store.latest();
      const state = stateOf(record);
      if (state === "no_subjects") return null;
      if (state === "current") return record;
      // A profile of these settings that only expired is still good while a new one fails.
      const usable = state === "expired" ? record : null;
      const failure = lastFailure();
      if (failure && clock().getTime() - Date.parse(failure.at) < PROFILE_RETRY_AFTER_MS) {
        return usable;
      }
      try {
        return await build(
          state === "missing" ? "created" : state === "expired" ? "refresh" : state
        );
      } catch (error) {
        logger.warn("Editorial profile could not be built", {
          state,
          error: error instanceof Error ? error.message : String(error)
        });
        return usable;
      }
    },

    async regenerate() {
      if (subjects.length === 0) {
        throw Object.assign(new Error("Set the blog's subjects (OPENBLOG_SUBJECTS) first"), {
          code: "no_subjects"
        });
      }
      return build("requested");
    },

    history: (limit) => store.history(limit)
  };
}
