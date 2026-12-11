import type { FastifyInstance } from "fastify";

import type { Application, SettingsService } from "@openblog/app";
import { SettingsValidationError } from "@openblog/config";

import { ApiError } from "../errors";
import { createAuthGuard } from "../plugins/access";
import type { ApiKeyOption } from "../plugins/auth";

export interface SecretRoutesOptions {
  application: Application;
  apiKey?: ApiKeyOption;
}

const errorResponse = {
  type: "object",
  properties: { error: { type: "string" }, code: { type: "string" } },
  required: ["error", "code"]
} as const;

/** What a read returns: never the value (ADR-049). */
const secretStatus = {
  type: "object",
  properties: {
    name: { type: "string" },
    set: { type: "boolean" },
    source: { type: ["string", "null"], enum: ["env", "stored", null] },
    updatedAt: { type: ["string", "null"] }
  },
  required: ["name", "set", "source", "updatedAt"],
  additionalProperties: false
} as const;

const nameParams = {
  type: "object",
  properties: { name: { type: "string", pattern: "^[A-Z0-9_]{1,100}$" } },
  required: ["name"]
} as const;

/** Write-only credentials: set, replace and clear; reads report only whether each one is set. */
export async function registerSecretRoutes(
  app: FastifyInstance,
  { application, apiKey }: SecretRoutesOptions
): Promise<void> {
  app.addHook("onRequest", createAuthGuard({ apiKey, access: application.access }));

  const settings = (): SettingsService => {
    if (!application.settings) {
      throw new ApiError(503, "settings_unavailable", "Stored settings need the SQLite store");
    }
    return application.settings;
  };

  const change = (name: string, value: string | null) => {
    try {
      const { status, version } = settings().setSecret(name, value, { author: "api" });
      return { ...status, settingsVersion: version.id };
    } catch (error) {
      if (error instanceof SettingsValidationError) {
        throw new ApiError(400, error.code, error.message);
      }
      throw error;
    }
  };

  const changed = {
    type: "object",
    properties: { ...secretStatus.properties, settingsVersion: { type: "integer" } },
    required: [...secretStatus.required, "settingsVersion"],
    additionalProperties: false
  } as const;

  app.get(
    "/settings/secrets",
    {
      schema: {
        summary: "Credentials and whether each is set",
        description:
          "Values are never returned; `source` says whether the environment or the encrypted store provides it.",
        tags: ["settings"],
        response: {
          200: {
            type: "object",
            properties: { secrets: { type: "array", items: secretStatus } },
            required: ["secrets"]
          },
          503: errorResponse
        }
      }
    },
    async () => ({ secrets: settings().secretStatus() })
  );

  app.put<{ Params: { name: string }; Body: { value: string } }>(
    "/settings/secrets/:name",
    {
      schema: {
        summary: "Set or replace a credential",
        description:
          "Stored encrypted (AES-256-GCM). The next run uses it; a credential set by an environment variable is locked (`400`). The response never contains the value.",
        tags: ["settings"],
        params: nameParams,
        body: {
          type: "object",
          properties: { value: { type: "string", minLength: 1, maxLength: 4096 } },
          required: ["value"],
          additionalProperties: false
        },
        response: { 200: changed, 400: errorResponse, 503: errorResponse }
      }
    },
    async (request) => change(request.params.name, request.body.value)
  );

  app.delete<{ Params: { name: string } }>(
    "/settings/secrets/:name",
    {
      schema: {
        summary: "Clear a stored credential",
        tags: ["settings"],
        params: nameParams,
        response: { 200: changed, 400: errorResponse, 503: errorResponse }
      }
    },
    async (request) => change(request.params.name, null)
  );
}
