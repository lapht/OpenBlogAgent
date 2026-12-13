import { agentOf, COVER_REPLY, NO_CLAIMS } from "./routed-provider";

/**
 * Fake provider that replays scripted replies (the last one repeats) and records prompts. A
 * fact-check prompt (ADR-064) is answered with no claim, a cover prompt (ADR-066) with a photo,
 * and neither is part of the script, so the
 * scripts of the steps around it keep their order.
 */
export function scriptedProvider(...replies: string[]) {
  const prompts: string[] = [];
  const factCheckPrompts: string[] = [];
  return {
    prompts,
    factCheckPrompts,
    id: "fake",
    async generate(request: { prompt: string }) {
      if (agentOf(request.prompt) === "factcheck") {
        factCheckPrompts.push(request.prompt);
        return { text: NO_CLAIMS, model: "fake" };
      }
      // So is the cover agent's (ADR-066): it describes a photo.
      if (agentOf(request.prompt) === "cover") {
        return { text: COVER_REPLY, model: "fake" };
      }
      prompts.push(request.prompt);
      const text = replies[Math.min(prompts.length, replies.length) - 1];
      return { text, model: "fake" };
    }
  };
}
