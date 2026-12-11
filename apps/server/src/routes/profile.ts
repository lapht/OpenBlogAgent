import type { FastifyInstance } from "fastify";

import type { Application, ProfileService } from "@openblog/app";

import { ApiError } from "../errors";
import { createAuthGuard } from "../plugins/access";
import type { ApiKeyOption } from "../plugins/auth";

export interface ProfileRoutesOptions {
  application: Application;
  apiKey?: ApiKeyOption;
}

/** The editorial profile built from the subjects (ADR-060): read-only, plus a rebuild. */
export function registerProfileRoutes(
  app: FastifyInstance,
  { application, apiKey }: ProfileRoutesOptions
): void {
  app.addHook("onRequest", createAuthGuard({ apiKey, access: application.access }));

  const service = (): ProfileService => {
    const profile = application.profile;
    if (!profile) {
      throw new ApiError(501, "not_available", "The editorial profile needs the SQLite store");
    }
    return profile;
  };

  app.get(
    "/profile",
    {
      schema: {
        summary: "The editorial profile",
        description:
          "What the agent knows about the blog, built by the model from `OPENBLOG_SUBJECTS`, the language, audience and tone: subtopics, keywords, reader questions and angles per subject. `state` says whether it matches the settings (`current`, `no_subjects`, `missing`, `settings_changed`, `expired`); the scheduler rebuilds it before its next collection.",
        tags: ["profile"]
      }
    },
    async () => {
      const view = service().view();
      return {
        state: view.state,
        subjects: view.subjects,
        excluded: view.excluded,
        language: view.language,
        lastFailure: view.lastFailure,
        profile: view.record
      };
    }
  );

  app.post(
    "/profile/regenerate",
    {
      schema: {
        summary: "Rebuild the editorial profile now",
        description:
          "Asks the model for a new version of the profile and waits for it. `400 no_subjects` without subjects; `502 profile_failed` when the model's reply stays invalid or the provider fails.",
        tags: ["profile"]
      }
    },
    async () => {
      try {
        return { profile: await service().regenerate() };
      } catch (error) {
        if ((error as { code?: string }).code === "no_subjects") {
          throw new ApiError(400, "no_subjects", (error as Error).message);
        }
        throw new ApiError(
          502,
          "profile_failed",
          `The profile could not be built: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
  );
}
