import type { FastifyInstance } from "fastify";

import type { Application, ConnectionResult, SettingsService } from "@openblog/app";
import {
  SETTING_GROUPS,
  SettingsValidationError,
  settingsCatalog,
  type SettingKey
} from "@openblog/config";

import { ApiError } from "../errors";
import { createAuthGuard } from "../plugins/access";
import type { ApiKeyOption } from "../plugins/auth";

export interface SettingsRoutesOptions {
  application: Application;
  apiKey?: ApiKeyOption;
}

const errorResponse = {
  type: "object",
  properties: {
    error: { type: "string" },
    code: { type: "string" },
    fields: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "For `invalid_settings`: the message for each refused setting."
    }
  },
  required: ["error", "code"]
} as const;

const nullableString = { type: ["string", "null"] } as const;

const versionRecord = {
  type: "object",
  properties: {
    id: { type: "integer" },
    createdAt: { type: "string" },
    author: { type: "string" },
    note: nullableString,
    settings: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "Raw values of the runtime settings stored in this version (never credentials)."
    }
  }
} as const;

const connectionResult = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    target: { type: "string" },
    latencyMs: { type: "integer" },
    detail: { type: "string" },
    model: { type: "string" },
    code: { type: "string" },
    samples: { type: "array", items: { type: "string" } },
    sources: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          url: { type: "string" },
          status: { type: "string" },
          count: { type: "integer" },
          error: { type: "string" }
        }
      }
    }
  },
  required: ["ok", "target", "latencyMs", "detail"]
} as const;

/**
 * Errors are recognized by name, not class: the application may come from another build of
 * `@openblog/app` than the server's (tests import the sources, the server the compiled package).
 */
const named = <T extends string>(error: unknown, name: string): error is Error & { code: T } =>
  error instanceof Error && error.name === name;

/** A value as an environment variable would hold it, for the form. */
const asText = (value: unknown): string | null =>
  value === undefined || value === null
    ? null
    : Array.isArray(value)
      ? value.join(",")
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);

/**
 * The configuration endpoints (ADR-053): effective settings with their source and lock, updates
 * as new versions, history and rollback, and connection tests. Credentials stay write-only: they
 * are reported as set or not, and changed through `/settings/secrets/{name}`.
 */
export async function registerSettingsRoutes(
  app: FastifyInstance,
  { application, apiKey }: SettingsRoutesOptions
): Promise<void> {
  app.addHook("onRequest", createAuthGuard({ apiKey, access: application.access }));

  const settings = (): SettingsService => {
    if (!application.settings) {
      throw new ApiError(
        503,
        "settings_unavailable",
        "Stored settings need the SQLite store and the server's environment"
      );
    }
    return application.settings;
  };

  const invalid = (error: unknown): never => {
    if (named(error, "SettingsValidationError")) {
      const fields = (error as unknown as SettingsValidationError).fields;
      throw new ApiError(400, error.code, error.message, {}, { fields });
    }
    throw error;
  };

  app.get(
    "/settings",
    {
      schema: {
        summary: "Every setting with its effective value, source and lock",
        description:
          "Grouped as the dashboard shows them. `source` is `env`, `stored` or `default`; a `locked` setting is set by an environment variable and cannot be changed here. Credentials report only `set`. Bootstrap settings are read-only.",
        tags: ["settings"],
        response: {
          200: {
            type: "object",
            properties: {
              version: { type: ["integer", "null"] },
              groups: {
                type: "array",
                items: {
                  type: "object",
                  properties: { id: { type: "string" }, label: { type: "string" } }
                }
              },
              fields: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    key: { type: "string" },
                    group: { type: "string" },
                    kind: { type: "string", enum: ["bootstrap", "runtime", "credential"] },
                    type: { type: "string" },
                    options: { type: "array", items: { type: "string" } },
                    default: { type: "string" },
                    description: { type: "string" },
                    source: { type: "string", enum: ["env", "stored", "default"] },
                    locked: { type: "boolean" },
                    secret: { type: "boolean" },
                    value: nullableString,
                    stored: nullableString,
                    set: { type: "boolean" }
                  }
                }
              }
            }
          },
          503: errorResponse
        }
      }
    },
    async () => {
      const service = settings();
      const view = service.show();
      const stored = service.exportStored() as Record<string, string | undefined>;
      const effective = new Map(view.fields.map((field) => [field.key, field]));
      const secrets = new Map(service.secretStatus().map((status) => [status.name, status]));
      return {
        version: view.version,
        groups: SETTING_GROUPS.map(({ id, label }) => ({ id, label })),
        fields: settingsCatalog().map((descriptor) => {
          const field = effective.get(descriptor.key)!;
          const secret = secrets.get(descriptor.key);
          return {
            ...descriptor,
            source: field.source,
            locked: field.locked,
            secret: field.secret,
            // Never a credential's value: only whether it is set.
            value: field.secret ? null : asText(field.value),
            stored: field.secret ? null : (stored[descriptor.key as SettingKey] ?? null),
            set: field.secret
              ? (secret?.set ?? field.source !== "default")
              : field.value !== undefined
          };
        })
      };
    }
  );

  app.put<{ Body: { changes: Record<string, string | null>; note?: string } }>(
    "/settings",
    {
      schema: {
        summary: "Change runtime settings",
        description:
          'Writes a new settings version: the active values with `changes` applied (`null` or `""` removes a stored value, back to the default). Validated as a whole before writing: a bootstrap setting, a credential, a key locked by the environment or an invalid value is refused with `400 invalid_settings` and `fields` (the message per setting), and nothing is written. The next run uses the new version; runs in progress keep theirs.',
        tags: ["settings"],
        body: {
          type: "object",
          properties: {
            changes: {
              type: "object",
              minProperties: 1,
              maxProperties: 200,
              additionalProperties: { type: ["string", "null"], maxLength: 4000 }
            },
            note: { type: "string", minLength: 1, maxLength: 500 }
          },
          required: ["changes"],
          additionalProperties: false
        },
        response: { 200: versionRecord, 400: errorResponse, 503: errorResponse }
      }
    },
    async (request) => {
      try {
        return settings().update(request.body.changes, {
          author: "dashboard",
          note: request.body.note
        });
      } catch (error) {
        return invalid(error);
      }
    }
  );

  app.get<{ Querystring: { limit?: number } }>(
    "/settings/history",
    {
      schema: {
        summary: "Stored settings versions, newest first",
        tags: ["settings"],
        querystring: {
          type: "object",
          properties: { limit: { type: "integer", minimum: 1, maximum: 200, default: 50 } }
        },
        response: {
          200: {
            type: "object",
            properties: {
              active: { type: ["integer", "null"] },
              versions: { type: "array", items: versionRecord }
            }
          },
          503: errorResponse
        }
      }
    },
    async (request) => ({
      active: settings().activeVersion(),
      versions: settings().history(request.query.limit ?? 50)
    })
  );

  app.post<{ Params: { version: number }; Body?: { note?: string } }>(
    "/settings/rollback/:version",
    {
      schema: {
        summary: "Restore the settings of an earlier version",
        description:
          "Records a new version holding the runtime settings of `version`. Credentials are not versioned and stay as they are. Refused like an update when a setting it would change is now locked by the environment.",
        tags: ["settings"],
        params: {
          type: "object",
          properties: { version: { type: "integer", minimum: 1 } },
          required: ["version"]
        },
        body: {
          type: ["object", "null"],
          properties: { note: { type: "string", minLength: 1, maxLength: 500 } },
          additionalProperties: false
        },
        response: { 200: versionRecord, 400: errorResponse, 404: errorResponse, 503: errorResponse }
      }
    },
    async (request) => {
      try {
        return settings().rollback(request.params.version, {
          author: "dashboard",
          note: request.body?.note
        });
      } catch (error) {
        if (named(error, "SettingsVersionNotFoundError")) {
          throw new ApiError(404, "not_found", error.message);
        }
        return invalid(error);
      }
    }
  );

  const test = async (run: () => Promise<ConnectionResult>): Promise<ConnectionResult> => {
    try {
      return await run();
    } catch (error) {
      if (named<"unknown_target" | "not_configured">(error, "ConnectionTestError")) {
        throw new ApiError(error.code === "unknown_target" ? 404 : 400, error.code, error.message);
      }
      throw error;
    }
  };

  const testSchema = (summary: string, description: string, params?: object, body?: object) => ({
    schema: {
      summary,
      description: `${description} Uses the active settings and publishes nothing. Answers 200 with \`ok: false\` and the reason when the target refused; 400 \`not_configured\` when there is nothing to test.`,
      tags: ["settings"],
      ...(params ? { params } : {}),
      ...(body ? { body } : {}),
      response: { 200: connectionResult, 400: errorResponse, 404: errorResponse }
    }
  });

  app.post<{ Params: { id: string } }>(
    "/settings/test/provider/:id",
    testSchema(
      "Test a model provider",
      "Sends one tiny prompt (a few tokens) and reports the model that answered and the latency.",
      {
        type: "object",
        properties: { id: { type: "string", minLength: 1, maxLength: 50 } },
        required: ["id"]
      }
    ),
    async (request) => test(() => application.connections.provider(request.params.id))
  );

  app.post<{ Params: { id: string } }>(
    "/settings/test/publisher/:id",
    testSchema(
      "Test a publisher",
      "WordPress: authenticates and lists one draft; Ghost: lists one post with the Admin API key; Markdown: writes and removes a probe file in the output directory. Nothing is created or changed on the site.",
      {
        type: "object",
        properties: { id: { type: "string", minLength: 1, maxLength: 50 } },
        required: ["id"]
      }
    ),
    async (request) => test(() => application.connections.publisher(request.params.id))
  );

  app.post<{ Body?: { type: "feed" | "sitemap"; url: string } }>(
    "/settings/test/source",
    testSchema(
      "Test a research source",
      "Fetches and parses one feed or sitemap through the safe fetcher (or, without a body, every source of OPENBLOG_RESEARCH_SOURCES_FILE) and reports the entries found. Nothing is stored.",
      undefined,
      {
        type: ["object", "null"],
        properties: {
          type: { type: "string", enum: ["feed", "sitemap"] },
          url: { type: "string", format: "uri", pattern: "^https?://", maxLength: 2000 }
        },
        required: ["type", "url"],
        additionalProperties: false
      }
    ),
    async (request) =>
      test(() =>
        application.connections.source(
          request.body ? { type: request.body.type, url: request.body.url } : undefined
        )
      )
  );

  app.post(
    "/settings/test/notification",
    testSchema(
      "Test the notification webhook",
      "Sends one test message to OPENBLOG_NOTIFY_WEBHOOK_URL in the configured format, whatever the configured events."
    ),
    async () => test(() => application.connections.notification())
  );
}
