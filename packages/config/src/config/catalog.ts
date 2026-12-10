import { z } from "zod";

import { SETTING_DESCRIPTIONS, SETTING_GROUPS } from "./catalog-data";
import { envSchema } from "./schema";
import { settingKind, type SettingKey, type SettingKind } from "./settings";

export { SETTING_DESCRIPTIONS, SETTING_GROUPS } from "./catalog-data";

export type SettingType = "string" | "number" | "boolean" | "enum" | "list";

/** What a form needs to edit one setting; derived from the Zod schema, so it cannot drift. */
export interface SettingDescriptor {
  key: SettingKey;
  group: (typeof SETTING_GROUPS)[number]["id"];
  kind: SettingKind;
  description: string;
  type: SettingType;
  /** Allowed values of an `enum`, or of the items of a `list` (comma-separated). */
  options?: string[];
  /** The schema default, as an environment variable would hold it; absent when there is none. */
  default?: string;
}

interface Shape {
  type: SettingType;
  options?: string[];
  default?: unknown;
}

/** Peels Zod wrappers (defaults, preprocess, transforms, pipes) down to what the value must be. */
function inspect(schema: z.ZodTypeAny, found: Shape = { type: "string" }): Shape {
  if (schema instanceof z.ZodDefault) {
    const value: unknown = schema._def.defaultValue();
    return inspect(schema._def.innerType, { ...found, default: found.default ?? value });
  }
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    return inspect(schema._def.innerType, found);
  }
  if (schema instanceof z.ZodEffects) {
    return inspect(schema._def.schema, found);
  }
  if (schema instanceof z.ZodPipeline) {
    // The output tells what the value means (a list of providers), the input its default.
    const input = inspect(schema._def.in, found);
    const output = inspect(schema._def.out, { type: "string" });
    return output.type === "list" ? { ...output, default: input.default } : input;
  }
  if (schema instanceof z.ZodArray) {
    const item = inspect(schema._def.type);
    return { ...found, type: "list", options: item.options };
  }
  if (schema instanceof z.ZodEnum) {
    const options = schema._def.values as string[];
    return options.length === 2 && options.includes("true") && options.includes("false")
      ? { ...found, type: "boolean" }
      : { ...found, type: "enum", options };
  }
  if (schema instanceof z.ZodNumber) {
    return { ...found, type: "number" };
  }
  return found;
}

const asText = (value: unknown): string | undefined =>
  value === undefined ? undefined : Array.isArray(value) ? value.join(",") : String(value);

const groupOf = new Map<string, SettingDescriptor["group"]>(
  SETTING_GROUPS.flatMap((group) => group.keys.map((key) => [key, group.id] as const))
);

/** Every setting with its group, kind, type, options, default and description. */
export function settingsCatalog(): SettingDescriptor[] {
  return SETTING_GROUPS.flatMap((group) =>
    group.keys.map((key) => {
      const shape = inspect(envSchema.shape[key] as z.ZodTypeAny);
      const { options } = shape;
      return {
        key,
        group: groupOf.get(key)!,
        kind: settingKind(key)!,
        description: SETTING_DESCRIPTIONS[key],
        type: shape.type,
        ...(options ? { options } : {}),
        ...(asText(shape.default) !== undefined ? { default: asText(shape.default) } : {})
      };
    })
  );
}
