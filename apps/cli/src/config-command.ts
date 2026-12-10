import fs from "node:fs";

import {
  openSettings,
  parseSecretsKey,
  resetSecrets,
  type SecretStatus,
  type SettingsView
} from "@openblog/app";
import { SettingsValidationError, type EnvSchema } from "@openblog/config";
import { parse as parseYaml } from "yaml";

import type { ParsedCommand } from "./args";
import { EXIT } from "./report";

type ConfigCommand = Extract<ParsedCommand, { name: "config" }>;
type SecretsCommand = Extract<ParsedCommand, { name: "secrets" }>;
type Emit = (summary: object, human: string) => void;

const display = (field: SettingsView["fields"][number]): string => {
  if (field.secret) return field.source === "default" ? "(unset)" : "(set)";
  if (field.value === undefined) return "(unset)";
  return Array.isArray(field.value) ? field.value.join(",") : String(field.value);
};

function formatShow(view: SettingsView): string {
  const width = Math.max(...view.fields.map((field) => field.key.length));
  const lines = view.fields.map(
    (field) =>
      `${field.key.padEnd(width)}  ${field.source.padEnd(7)}  ${field.kind.padEnd(10)}  ${display(field)}${field.locked && field.kind === "runtime" ? "  (locked by env)" : ""}`
  );
  const header = `Settings version: ${view.version ?? "none stored (environment and defaults)"}`;
  return [header, "", ...lines].join("\n");
}

/** Reads a JSON or YAML file of `KEY: value` pairs; scalars become strings like env values. */
function readSettingsFile(file: string): Record<string, unknown> {
  const parsed: unknown = parseYaml(fs.readFileSync(file, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${file}: expected an object of KEY: value pairs`);
  }
  return Object.fromEntries(
    Object.entries(parsed as Record<string, unknown>).map(([key, value]) => [
      key,
      typeof value === "number" || typeof value === "boolean" ? String(value) : value
    ])
  );
}

/** `openblog config ...`: only the settings of the database are opened (ADR-048). */
export async function runConfigCommand(
  command: ConfigCommand,
  config: EnvSchema,
  environment: Record<string, string | undefined>,
  emit: Emit
): Promise<number> {
  const { settings, close } = await openSettings(config, environment);
  try {
    const meta = { author: "cli" as const, note: command.options.note };
    switch (command.action) {
      case "show": {
        const view = settings.show();
        const fields = view.fields.map(({ key, kind, source, locked, secret, value }) => ({
          key,
          kind,
          source,
          locked,
          ...(secret ? { secret: true, set: source !== "default" } : { value: value ?? null })
        }));
        emit(
          {
            command: "config",
            action: "show",
            status: "ok",
            exitCode: EXIT.ok,
            version: view.version,
            fields
          },
          formatShow(view)
        );
        return EXIT.ok;
      }
      case "history": {
        const versions = settings.history(50);
        emit(
          { command: "config", action: "history", status: "ok", exitCode: EXIT.ok, versions },
          versions.length === 0
            ? "No stored settings versions."
            : versions
                .map(
                  (version) =>
                    `${String(version.id).padStart(4)}  ${version.createdAt}  ${version.author.padEnd(9)}  ${Object.keys(version.settings).length} setting(s)${version.note ? `  ${version.note}` : ""}`
                )
                .join("\n")
        );
        return EXIT.ok;
      }
      case "export": {
        const stored = settings.exportStored();
        emit(stored, JSON.stringify(stored, null, 2));
        return EXIT.ok;
      }
      case "set":
      case "unset":
      case "import": {
        const record =
          command.action === "import"
            ? settings.replace(readSettingsFile(command.file), {
                ...meta,
                author: "import"
              })
            : settings.update(
                { [command.key]: command.action === "set" ? command.value : null },
                meta
              );
        emit(
          {
            command: "config",
            action: command.action,
            status: "ok",
            exitCode: EXIT.ok,
            version: record.id
          },
          `Stored settings version ${record.id}; the next run uses it.`
        );
        return EXIT.ok;
      }
    }
  } finally {
    await close();
  }
}

/** Reads everything piped on stdin; refuses a terminal, where a typed value would be echoed. */
export async function readProcessStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    throw new SettingsValidationError([
      'pipe the value on stdin, e.g. `printf %s "$TOKEN" | openblog secrets set NAME`'
    ]);
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

const formatStatus = (status: SecretStatus): string =>
  `${status.name}  ${status.set ? `set (${status.source})` : "unset"}${status.updatedAt ? `  updated ${status.updatedAt}` : ""}`;

/** `openblog secrets ...`: write-only credentials (ADR-049). No output ever contains a value. */
export async function runSecretsCommand(
  command: SecretsCommand,
  config: EnvSchema,
  environment: Record<string, string | undefined>,
  emit: Emit,
  readStdin: () => Promise<string>
): Promise<number> {
  if (command.action === "reset") {
    // Without opening the key: this is the way out when it is lost.
    const reset = await resetSecrets(config, { author: "cli" });
    emit(
      { command: "secrets", action: "reset", status: "ok", exitCode: EXIT.ok, count: reset.count },
      `Deleted ${reset.count} stored credential(s); set them again with \`openblog secrets set\`.`
    );
    return EXIT.ok;
  }
  const { settings, close } = await openSettings(config, environment);
  try {
    switch (command.action) {
      case "list": {
        const secrets = settings.secretStatus();
        emit(
          { command: "secrets", action: "list", status: "ok", exitCode: EXIT.ok, secrets },
          secrets.map(formatStatus).join("\n")
        );
        return EXIT.ok;
      }
      case "set":
      case "clear": {
        const value =
          command.action === "clear"
            ? null
            : (command.value ?? (await readStdin()).replace(/\r?\n$/, ""));
        const { status, version } = settings.setSecret(command.key, value, { author: "cli" });
        emit(
          {
            command: "secrets",
            action: command.action,
            status: "ok",
            exitCode: EXIT.ok,
            secret: status,
            version: version.id
          },
          `${formatStatus(status)}; settings version ${version.id}, the next run uses it.`
        );
        return EXIT.ok;
      }
      case "rotate-key": {
        // With OPENBLOG_SECRETS_KEY the new key is the operator's to give and to put in place.
        let newKey: Buffer | undefined;
        if (config.OPENBLOG_SECRETS_KEY) {
          const given = environment.OPENBLOG_SECRETS_NEW_KEY;
          if (!given) {
            throw new SettingsValidationError([
              "the key comes from OPENBLOG_SECRETS_KEY: run again with the new key in OPENBLOG_SECRETS_NEW_KEY, then replace OPENBLOG_SECRETS_KEY with it"
            ]);
          }
          newKey = parseSecretsKey(given, "OPENBLOG_SECRETS_NEW_KEY");
        }
        const rotated = settings.rotateSecretsKey(newKey);
        emit(
          {
            command: "secrets",
            action: "rotate-key",
            status: "ok",
            exitCode: EXIT.ok,
            count: rotated.count,
            keyFile: rotated.keyFile ?? null
          },
          rotated.keyFile
            ? `Re-encrypted ${rotated.count} credential(s); the new key is in ${rotated.keyFile}. Back it up with the database.`
            : `Re-encrypted ${rotated.count} credential(s) with OPENBLOG_SECRETS_NEW_KEY: set OPENBLOG_SECRETS_KEY to it before the next start.`
        );
        return EXIT.ok;
      }
    }
  } finally {
    await close();
  }
}
