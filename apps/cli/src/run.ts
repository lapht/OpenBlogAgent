import os from "node:os";

import { loadEnv } from "@openblog/config";
import {
  createApplication,
  ResearchError,
  rotateApiKey,
  type Application,
  type ApplicationOverrides,
  type ResearchService
} from "@openblog/app";
import { logger } from "@openblog/logger";
import { OPENBLOG_VERSION } from "@openblog/shared";

import { HELP, parseCommand, UsageError, type ParsedCommand } from "./args";
import { readProcessStdin, runConfigCommand, runSecretsCommand } from "./config-command";
import { createDryRunPublisher, prepareDryRunWorkspace, type DryRunWorkspace } from "./dry-run";
import {
  EXIT,
  formatCandidate,
  formatCandidates,
  formatResearch,
  formatSchedule,
  formatRunList,
  formatSummary,
  reportApprovalOutcome,
  reportRunOutcome,
  summarizeApproval,
  summarizeResearch,
  summarizeSchedule,
  exitCodeForSchedule,
  summarizeRejection,
  summarizeRun,
  type CliSummary
} from "./report";

export interface RunCliOptions {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  overrides?: ApplicationOverrides;
  /** Where results go; defaults to the process streams. */
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  /** Reads a piped value (`secrets set NAME` without a value); defaults to the process stdin. */
  readStdin?: () => Promise<string>;
}

/** Who is running the command, recorded as the approver. */
function currentUser(): string {
  try {
    return os.userInfo().username;
  } catch {
    return process.env.USER ?? "unknown";
  }
}

function requireResearch(app: Application): ResearchService {
  if (!app.research) {
    throw new ResearchError(
      "backlog_unavailable",
      "The topic backlog needs the SQLite memory store"
    );
  }
  return app.research;
}

/** Parses arguments, builds the application and runs one command. Returns the exit code. */
export async function runCli(options: RunCliOptions = {}): Promise<number> {
  const stdout = options.stdout ?? ((text: string) => void process.stdout.write(`${text}\n`));
  const stderr = options.stderr ?? ((text: string) => void process.stderr.write(`${text}\n`));

  let command: ParsedCommand;
  try {
    command = parseCommand(options.argv ?? process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    stderr(`${error.message}\n\n${HELP}`);
    return EXIT.usage;
  }

  if (command.name === "help") {
    stdout(HELP);
    return EXIT.ok;
  }
  if (command.name === "version") {
    stdout(command.options.json ? JSON.stringify({ version: OPENBLOG_VERSION }) : OPENBLOG_VERSION);
    return EXIT.ok;
  }

  const { options: flags } = command;
  const emit = (summary: object, human: string): void =>
    stdout(flags.json ? JSON.stringify(summary) : human);
  let workspace: DryRunWorkspace | undefined;

  try {
    const source = { ...(options.env ?? process.env) };
    // The variables the configuration is loaded from; they lock their fields over stored settings.
    let environment: Record<string, string | undefined> = source;
    let config = loadEnv(environment);
    let overrides = options.overrides;

    // --publisher wins over OPENBLOG_DEFAULT_PUBLISHER; a dry run needs a name for its stand-in.
    const publisherId = flags.publisher ?? config.OPENBLOG_DEFAULT_PUBLISHER;
    if (flags.publisher) {
      environment = { ...environment, OPENBLOG_DEFAULT_PUBLISHER: flags.publisher };
      config = loadEnv(environment);
    }

    if (command.name === "config") {
      return await runConfigCommand(command, config, environment, emit);
    }
    if (command.name === "secrets") {
      return await runSecretsCommand(
        command,
        config,
        environment,
        emit,
        options.readStdin ?? readProcessStdin
      );
    }

    if (flags.dryRun && command.name !== "list" && command.name !== "topics") {
      const dryId = publisherId ?? "markdown";
      workspace = prepareDryRunWorkspace(config);
      environment = {
        ...environment,
        OPENBLOG_DEFAULT_PUBLISHER: dryId,
        OPENBLOG_MEMORY_DB_PATH: workspace.dbPath
      };
      config = loadEnv(environment);
      overrides = { ...overrides, publishers: [createDryRunPublisher(dryId)] };
    }

    if (command.name === "api-key") {
      // Needs no provider or database: only the key file in the data directory.
      const rotated = rotateApiKey(config);
      emit(
        {
          command: "api-key",
          status: "ok",
          exitCode: EXIT.ok,
          apiKey: rotated.key,
          path: rotated.path
        },
        `New API key (stored in ${rotated.path}; the running server picks it up on its next request):\n\n  ${rotated.key}\n`
      );
      return EXIT.ok;
    }

    const app = await createApplication(config, { ...overrides, environment });
    try {
      switch (command.name) {
        case "list": {
          const recovered = flags.recoverStale ? await app.recoverStaleRuns() : [];
          if (flags.recoverStale) {
            logger.info("Recovered stale runs", {
              count: recovered.length,
              workflowIds: recovered
            });
          }
          const runs = await app.listRuns();
          emit({ command: "list", status: "ok", exitCode: EXIT.ok, runs }, formatRunList(runs));
          return EXIT.ok;
        }
        case "research": {
          const research = requireResearch(app);
          const summary = summarizeResearch(await research.collect());
          emit(summary, formatResearch(summary));
          return summary.exitCode;
        }
        case "schedule": {
          if (!app.scheduler) {
            throw new ResearchError(
              "backlog_unavailable",
              "The scheduler needs the SQLite memory store"
            );
          }
          const outcome = await app.scheduler.runOnce({ collect: flags.collect });
          const runCode =
            outcome.status === "ran" ? reportRunOutcome(outcome.result, logger) : EXIT.ok;
          const code = exitCodeForSchedule(outcome, runCode);
          const summary = summarizeSchedule(outcome, code, flags.dryRun);
          emit(summary, formatSchedule(summary));
          return code;
        }
        case "password": {
          if (!app.access) {
            throw Object.assign(new Error("The dashboard password needs the SQLite store"), {
              code: "access_unavailable"
            });
          }
          app.access.resetPassword();
          emit(
            { command: "password reset", status: "ok", exitCode: EXIT.ok },
            "Password removed and every dashboard session signed out. Open the dashboard: it asks for a new setup code, printed in the server's log (docker logs <container>)."
          );
          return EXIT.ok;
        }
        case "embeddings": {
          if (!app.semantic) {
            throw Object.assign(
              new Error(
                "Embeddings are off: set OPENBLOG_EMBEDDINGS_PROVIDER (ollama or openai-compatible)"
              ),
              { code: "embeddings_off" }
            );
          }
          const { model, embedded } = await app.semantic.backfill();
          emit(
            { command: "embeddings backfill", status: "ok", exitCode: EXIT.ok, model, embedded },
            `Embedded ${embedded} article(s) with ${model}`
          );
          return EXIT.ok;
        }
        case "site": {
          if (!app.sitePosts) {
            throw Object.assign(new Error("The blog's posts need the SQLite store"), {
              code: "not_available"
            });
          }
          if (command.action === "status") {
            const status = app.sitePosts.status();
            emit(
              { command: "site status", status: "ok", exitCode: EXIT.ok, site: status },
              `${status.posts} live post(s) of ${status.publisherId} known; ${
                status.lastSync
                  ? `last read ${status.lastSync.syncedAt}${status.lastSync.error ? ` (failed: ${status.lastSync.error})` : ""}`
                  : "never read"
              }`
            );
            return EXIT.ok;
          }
          const result = await app.sitePosts.sync();
          const failed = result.status === "failed";
          emit(
            {
              command: "site sync",
              status: failed ? "error" : "ok",
              exitCode: failed ? EXIT.failed : EXIT.ok,
              result: result.status,
              publisherId: result.publisherId,
              posts: result.posts,
              ...(result.error ? { error: result.error } : {})
            },
            result.status === "synced"
              ? `Read ${result.posts} live post(s) from ${result.publisherId}`
              : result.status === "unsupported"
                ? `The ${result.publisherId} publisher cannot list posts: nothing to read`
                : `Could not read the posts of ${result.publisherId}: ${result.error}`
          );
          return failed ? EXIT.failed : EXIT.ok;
        }
        case "topics": {
          const research = requireResearch(app);
          switch (command.action) {
            case "list": {
              const candidates = research.list({ status: command.status });
              emit(
                { command: "topics list", status: "ok", exitCode: EXIT.ok, candidates },
                formatCandidates(candidates)
              );
              return EXIT.ok;
            }
            case "enrich": {
              if (command.id) {
                const candidate = await research.enrich(command.id);
                emit(
                  {
                    command: "topics enrich",
                    status: "ok",
                    exitCode: EXIT.ok,
                    candidates: [candidate]
                  },
                  formatCandidate(candidate)
                );
                return EXIT.ok;
              }
              const outcome = await research.enrichTop(flags.top!);
              const failed = outcome.failed.length > 0 && outcome.enriched.length === 0;
              const exitCode = failed ? EXIT.failed : EXIT.ok;
              emit(
                {
                  command: "topics enrich",
                  status: failed ? "failed" : "ok",
                  exitCode,
                  candidates: outcome.enriched,
                  failed: outcome.failed,
                  costUsd: outcome.costUsd,
                  totalTokens: outcome.totalTokens,
                  stoppedByBudget: outcome.stoppedByBudget
                },
                [
                  formatCandidates(outcome.enriched),
                  ...outcome.failed.map((entry) => `FAILED ${entry.title}: ${entry.error}`),
                  outcome.stoppedByBudget ? "Stopped: OPENBLOG_RESEARCH_MAX_COST reached." : "",
                  `${outcome.totalTokens} tokens, $${outcome.costUsd.toFixed(4)}`
                ]
                  .filter(Boolean)
                  .join("\n")
              );
              return exitCode;
            }
            case "accept": {
              const candidate = research.accept(command.id, {
                by: currentUser(),
                brief: command.brief,
                useEnrichment: flags.useEnrichment
              });
              emit(
                { command: "topics accept", status: "ok", exitCode: EXIT.ok, candidate },
                formatCandidate(candidate)
              );
              return EXIT.ok;
            }
            case "drop": {
              const candidate = research.drop(command.id, {
                by: currentUser(),
                reason: command.reason
              });
              emit(
                { command: "topics drop", status: "ok", exitCode: EXIT.ok, candidate },
                formatCandidate(candidate)
              );
              return EXIT.ok;
            }
            case "generate": {
              const { candidate, brief: grounded } = research.briefForGeneration(
                command.id,
                command.brief
              );
              const result = await app.workflow.run({ ...grounded, force: flags.force });
              if (result.workflowId) {
                research.markUsed(candidate.id, result.workflowId);
              }
              const code = reportRunOutcome(result, logger);
              const summary: CliSummary = {
                ...summarizeRun("generate", result, flags.dryRun),
                candidateId: candidate.id
              };
              emit(summary, formatSummary(summary));
              return code;
            }
          }
          return EXIT.failed;
        }
        case "approve": {
          const result = await app.workflow.approve(command.workflowId, {
            approvedBy: currentUser(),
            overrideReason: flags.override
          });
          const code = reportApprovalOutcome(result, logger);
          const summary = summarizeApproval(result, flags.dryRun);
          emit(summary, formatSummary(summary));
          return code;
        }
        case "reject": {
          const result = await app.workflow.reject(command.workflowId, {
            rejectedBy: currentUser(),
            reason: command.reason
          });
          logger.info("Article rejected", { workflowId: result.workflowId });
          const summary = summarizeRejection(result, flags.dryRun);
          emit(summary, formatSummary(summary));
          return EXIT.ok;
        }
        case "resume":
        case "revise":
        case "generate": {
          let result;
          if (command.name === "resume") {
            result = await app.workflow.resume(command.workflowId, { force: flags.force });
          } else if (command.name === "revise") {
            const revision = await app.workflow.revise(command.workflowId, {
              revisedBy: currentUser(),
              feedback: command.feedback
            });
            result = await revision.execute();
          } else {
            result = await app.workflow.run({ ...command.brief, force: flags.force });
          }
          const code = reportRunOutcome(result, logger);
          const summary: CliSummary = summarizeRun(command.name, result, flags.dryRun);
          emit(summary, formatSummary(summary));
          return code;
        }
      }
      return EXIT.failed;
    } finally {
      await app.dispose();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof Error && "code" in error ? String(error.code) : "error";
    logger.error("Command failed", { command: command.name, errorCode: code, error: message });
    emit(
      { command: command.name, status: "error", exitCode: EXIT.failed, error: { code, message } },
      `error: ${message}`
    );
    return EXIT.failed;
  } finally {
    workspace?.cleanup();
  }
}
