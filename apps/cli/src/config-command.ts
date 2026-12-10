import fs from "node:fs";

import { openSettings, type SettingsView } from "@openblog/app";
import type { EnvSchema } from "@openblog/config";
import { parse as parseYaml } from "yaml";

import type { ParsedCommand } from "./args";
import { EXIT } from "./report";

type ConfigCommand = Extract<ParsedCommand, { name: "config" }>;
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
