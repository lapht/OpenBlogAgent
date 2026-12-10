import type { EnvSchema } from "@openblog/config";
import type { LlmPort } from "@openblog/graph";
import type { Notifier } from "@openblog/notify";
import type { TextGenerationProvider } from "@openblog/providers";
import type { IPublisher } from "@openblog/publishers";
import {
  collectTopicCandidates,
  type ContentFetcher,
  type TopicSourceType
} from "@openblog/research";

import { loadResearchSources } from "./research";

/** The outcome of a connection test: what was checked, how long it took, and why it failed. */
export interface ConnectionResult {
  ok: boolean;
  /** `openrouter`, `wordpress`, `source`, `notification`... */
  target: string;
  latencyMs: number;
  detail: string;
  /** Provider tests: the model that answered. */
  model?: string;
  /** Source tests: entries found per source, and the first titles. */
  sources?: Array<{
    name: string;
    url: string;
    status: "ok" | "failed";
    count: number;
    error?: string;
  }>;
  samples?: string[];
  /** A stable code when it failed (`not_configured`, `auth`, `fetch_blocked`...). */
  code?: string;
}

/** Thrown for a test that cannot run at all (unknown or unconfigured target). */
export class ConnectionTestError extends Error {
  constructor(
    readonly code: "unknown_target" | "not_configured",
    message: string
  ) {
    super(message);
    this.name = "ConnectionTestError";
  }
}

/**
 * Connection tests of the configuration view (ADR-053). Each uses the active settings, publishes
 * nothing and creates nothing remotely: a provider gets one tiny prompt, a publisher a read-only
 * authenticated request (Markdown: a probe file written and removed), a source is fetched and
 * parsed, and the webhook gets one test message.
 */
export interface ConnectionTester {
  provider(id: string): Promise<ConnectionResult>;
  publisher(id: string): Promise<ConnectionResult>;
  /** One source given by type and URL, or every source of `OPENBLOG_RESEARCH_SOURCES_FILE`. */
  source(source?: { type: TopicSourceType; url: string }): Promise<ConnectionResult>;
  notification(): Promise<ConnectionResult>;
}

const PROVIDER_IDS = ["openrouter", "openai-compatible", "ollama"];

export function createConnectionTester(deps: {
  config: EnvSchema;
  /** The configured providers, in order (`createTextProviders`). */
  providers: TextGenerationProvider[];
  /** An injected model (tests): it answers for any provider id. */
  llm?: LlmPort;
  publishers: IPublisher[];
  fetcher: ContentFetcher;
  notifier?: Notifier;
  clock?: () => number;
}): ConnectionTester {
  const now = deps.clock ?? (() => performance.now());

  const timed = async (
    target: string,
    check: () => Promise<Omit<ConnectionResult, "ok" | "target" | "latencyMs">>
  ): Promise<ConnectionResult> => {
    const started = now();
    try {
      const result = await check();
      return { ok: true, target, latencyMs: Math.round(now() - started), ...result };
    } catch (error) {
      if (error instanceof ConnectionTestError) throw error;
      const code =
        error && typeof error === "object" && "kind" in error && typeof error.kind === "string"
          ? error.kind
          : error && typeof error === "object" && "code" in error && typeof error.code === "string"
            ? error.code
            : "failed";
      return {
        ok: false,
        target,
        latencyMs: Math.round(now() - started),
        code,
        detail: error instanceof Error ? error.message : String(error)
      };
    }
  };

  return {
    async provider(id) {
      if (!PROVIDER_IDS.includes(id)) {
        throw new ConnectionTestError(
          "unknown_target",
          `Unknown provider ${id} (one of ${PROVIDER_IDS.join(", ")})`
        );
      }
      const provider: LlmPort | undefined =
        deps.llm ?? deps.providers.find((candidate) => candidate.id === id);
      if (!provider) {
        throw new ConnectionTestError(
          "not_configured",
          id === "openrouter"
            ? "OpenRouter is not configured: set OPENROUTER_API_KEY"
            : id === "openai-compatible"
              ? "The OpenAI-compatible provider is not configured: set OPENAI_COMPATIBLE_BASE_URL"
              : `${id} is not in OPENBLOG_PROVIDERS`
        );
      }
      return timed(id, async () => {
        const result = await provider.generate({
          prompt: "Reply with the single word OK.",
          maxTokens: 5,
          temperature: 0
        });
        return { model: result.model, detail: `Answered: ${result.text.slice(0, 40)}` };
      });
    },

    async publisher(id) {
      const publisher = deps.publishers.find((candidate) => candidate.id === id);
      if (!publisher) {
        throw new ConnectionTestError(
          "not_configured",
          `Publisher ${id} is not configured (configured: ${deps.publishers.map((p) => p.id).join(", ") || "none"})`
        );
      }
      if (!publisher.checkConnection) {
        throw new ConnectionTestError("unknown_target", `Publisher ${id} has no connection test`);
      }
      return timed(id, () => publisher.checkConnection!());
    },

    async source(source) {
      const configs = source
        ? [
            {
              name: "test",
              type: source.type,
              url: source.url,
              weight: 1,
              include: [],
              exclude: []
            }
          ]
        : (() => {
            if (!deps.config.OPENBLOG_RESEARCH_SOURCES_FILE) {
              throw new ConnectionTestError(
                "not_configured",
                "Give a source to test, or set OPENBLOG_RESEARCH_SOURCES_FILE"
              );
            }
            return loadResearchSources(deps.config.OPENBLOG_RESEARCH_SOURCES_FILE);
          })();
      return timed("source", async () => {
        const collection = await collectTopicCandidates(configs, deps.fetcher);
        const sources = collection.sources.map((report) => ({
          name: report.name,
          url: report.url,
          status: report.status,
          count: report.count,
          ...(report.error ? { error: `${report.error.code}: ${report.error.message}` } : {})
        }));
        const failed = sources.filter((report) => report.status === "failed");
        if (failed.length === sources.length) {
          const error = new Error(
            failed.map((report) => `${report.name}: ${report.error}`).join("; ")
          );
          Object.assign(error, { code: collection.sources[0]?.error?.code ?? "source_failed" });
          throw error;
        }
        return {
          detail: `${collection.candidates.length} entries from ${sources.length - failed.length} of ${sources.length} source(s)`,
          sources,
          samples: collection.candidates.slice(0, 5).map((candidate) => candidate.title)
        };
      });
    },

    async notification() {
      const notifier = deps.notifier;
      if (!notifier?.test) {
        throw new ConnectionTestError("not_configured", "Set OPENBLOG_NOTIFY_WEBHOOK_URL first");
      }
      return timed("notification", () => notifier.test!());
    }
  };
}
