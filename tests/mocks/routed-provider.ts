export type Agent =
  "planner" | "writer" | "editor" | "seo" | "classification" | "factcheck" | "cover";
export type Reply = string | Error;

/** Identifies the agent that built a prompt. Retry prompts embed the original, so they route the same way. */
export function agentOf(prompt: string): Agent {
  // First: its prompts quote the article, which may contain any of the words below.
  if (prompt.includes("meticulous fact-checker") || prompt.includes("A fact-check found")) {
    return "factcheck";
  }
  if (prompt.includes("You choose the cover image") || prompt.includes("used as the cover of")) {
    return "cover";
  }
  if (prompt.includes("blog writer")) return "writer";
  if (prompt.includes("experienced editor")) return "editor";
  if (prompt.includes("outline")) return "planner";
  if (prompt.includes("SEO")) return "seo";
  return "classification";
}

/** A fact-check reply with no claim: nothing to fix. */
export const NO_CLAIMS = JSON.stringify({ claims: [] });

/** What the cover agent answers (ADR-066): fits both its brief and its alt text prompts. */
export const COVER_REPLY = JSON.stringify({
  query: "coffee cup desk",
  prompt: "Editorial photograph of a coffee cup on a wooden desk, natural light, no text.",
  alt: "A coffee cup on a wooden desk"
});

/**
 * Fake provider that replies per agent. Each queue is consumed in order and its last entry repeats;
 * an `Error` entry is thrown instead of returned. Records every prompt, in call order, with the model
 * the request asked for; the reply reports that model, or `fake` when the request named none.
 */
export function routedProvider(
  queues: Record<Exclude<Agent, "factcheck" | "cover">, Reply[]> & {
    factcheck?: Reply[];
    cover?: Reply[];
  }
) {
  const prompts: Array<{ agent: Agent; prompt: string; model?: string }> = [];
  const used: Record<Agent, number> = {
    planner: 0,
    writer: 0,
    editor: 0,
    seo: 0,
    classification: 0,
    factcheck: 0,
    cover: 0
  };
  return {
    prompts,
    id: "fake",
    calls: (agent: Agent) => prompts.filter((entry) => entry.agent === agent).length,
    /** Models requested by the calls of one agent, in order (undefined: the provider default). */
    modelsOf: (agent: Agent) =>
      prompts.filter((entry) => entry.agent === agent).map((entry) => entry.model),
    async generate(request: { prompt: string; model?: string }) {
      const agent = agentOf(request.prompt);
      prompts.push({ agent, prompt: request.prompt, model: request.model });
      // Without a script, the fact-check finds no claim to dispute and the cover agent describes a photo.
      const queue = queues[agent] ?? [agent === "cover" ? COVER_REPLY : NO_CLAIMS];
      const reply = queue[Math.min(used[agent]++, queue.length - 1)]!;
      if (reply instanceof Error) throw reply;
      return { text: reply, model: request.model ?? "fake", usage: { totalTokens: 10 } };
    }
  };
}
