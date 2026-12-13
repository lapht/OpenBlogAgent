import fs from "node:fs";
import path from "node:path";

import {
  PROMPT_AGENTS,
  PromptOverrideError,
  validatePromptTemplate,
  type PromptAgent,
  type PromptOverrides
} from "@openblog/agents";
import { ARTICLE_TYPES } from "@openblog/types";

/**
 * Reads `<dir>/<agent>.md` for each agent (`planner`, `writer`, `editor`, `seo`,
 * `classification`, `review`), and `<dir>/<agent>.<type>.md` for the overrides of one article
 * type (`writer.tutorial.md`, ADR-063). A missing file keeps the built-in prompt; an unreadable or
 * invalid one throws, so a bad override stops the application at startup instead of a run halfway.
 */
export function loadPromptOverrides(dir: string): PromptOverrides {
  const root = path.resolve(dir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`OPENBLOG_PROMPTS_DIR ${root} is not a directory`);
  }

  const overrides: PromptOverrides = {};
  for (const agent of PROMPT_AGENTS) {
    const general = readOverride(root, agent, `${agent}.md`);
    if (general !== undefined) overrides[agent] = general;
    for (const type of ARTICLE_TYPES) {
      const typed = readOverride(root, agent, `${agent}.${type}.md`);
      if (typed === undefined) continue;
      overrides.byType ??= {};
      overrides.byType[type] = { ...overrides.byType[type], [agent]: typed };
    }
  }

  return overrides;
}

/** The validated text of one override file; undefined when the file does not exist. */
function readOverride(root: string, agent: PromptAgent, name: string): string | undefined {
  const file = path.join(root, name);
  if (!fs.existsSync(file)) {
    return undefined;
  }

  let text: string;
  try {
    text = fs.readFileSync(file, "utf8").trimEnd();
  } catch (error) {
    throw new Error(
      `Cannot read the prompt override ${file}: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  try {
    validatePromptTemplate(agent, text);
  } catch (error) {
    if (error instanceof PromptOverrideError) {
      throw new Error(`${file}: ${error.message}`);
    }
    throw error;
  }
  return text;
}
