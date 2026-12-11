/** One group of a robots.txt that applies to us: its allow and disallow path prefixes. */
interface Rule {
  allow: boolean;
  path: string;
}

/**
 * The rules of a robots.txt for `agent` (the most specific group naming a token of it, else `*`).
 * Unknown lines are ignored, like crawlers do.
 */
export function parseRobots(text: string, agent: string): Rule[] {
  const token = agent.toLowerCase().split(/[\s/]/)[0] ?? "";
  const groups: Array<{ agents: string[]; rules: Rule[] }> = [];
  let current: { agents: string[]; rules: Rule[] } | undefined;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const match = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!match) continue;
    const field = match[1]!.toLowerCase();
    const value = match[2]!.trim();
    if (field === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (field === "allow" || field === "disallow") {
      // An empty Disallow allows everything: no rule.
      if (value) current.rules.push({ allow: field === "allow", path: value });
    }
  }
  const named = groups.find((group) => token && group.agents.some((name) => name === token));
  return (named ?? groups.find((group) => group.agents.includes("*")))?.rules ?? [];
}

function matches(pattern: string, path: string): boolean {
  // `*` matches anything, a final `$` anchors the end (Google's and RFC 9309's extensions).
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const regex = new RegExp(
    `^${body
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}${anchored ? "$" : ""}`
  );
  return regex.test(path);
}

/** Whether `path` (with its query) may be fetched under these rules: the longest match wins, Allow on a tie. */
export function robotsAllow(rules: Rule[], path: string): boolean {
  let best: Rule | undefined;
  for (const rule of rules) {
    if (!matches(rule.path, path)) continue;
    if (
      !best ||
      rule.path.length > best.path.length ||
      (rule.path.length === best.path.length && rule.allow)
    ) {
      best = rule;
    }
  }
  return best ? best.allow : true;
}
