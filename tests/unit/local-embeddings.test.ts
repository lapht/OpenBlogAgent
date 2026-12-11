import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { LocalEmbeddingProvider, localModelAvailable } from "../../packages/providers/src/local";

// The model is downloaded by `npm run models:fetch` (CI does it; the image ships it).
const modelDir = path.resolve(__dirname, "../../models/paraphrase-multilingual-MiniLM-L12-v2");
const available = localModelAvailable(modelDir);
const cosine = (a: number[], b: number[]) =>
  a.reduce((sum, value, index) => sum + value * b[index]!, 0);

describe("local embeddings", () => {
  it("reports a missing model as a provider error, not a crash", async () => {
    const provider = new LocalEmbeddingProvider({ modelDir: "/nonexistent/model" });
    expect(localModelAvailable("/nonexistent/model")).toBe(false);
    await expect(provider.embed({ input: ["x"] })).rejects.toThrow(/models:fetch/);
  });

  it.skipIf(!available)(
    "embeds offline, deterministically and across languages",
    async () => {
      const provider = new LocalEmbeddingProvider({ modelDir });
      const { vectors, model } = await provider.embed({
        input: [
          "How to deploy applications on Kubernetes",
          "Come distribuire applicazioni su Kubernetes",
          "Ricetta del pane con lievito madre"
        ]
      });
      expect(model).toBe("paraphrase-multilingual-MiniLM-L12-v2");
      expect(vectors[0]).toHaveLength(384);
      // Normalized: the cosine is the dot product.
      expect(cosine(vectors[0]!, vectors[0]!)).toBeCloseTo(1, 5);
      expect(cosine(vectors[0]!, vectors[1]!)).toBeGreaterThan(0.7);
      expect(cosine(vectors[0]!, vectors[2]!)).toBeLessThan(0.3);
      const again = await provider.embed({ input: ["How to deploy applications on Kubernetes"] });
      expect(again.vectors[0]).toEqual(vectors[0]);
      // Released (as after idle minutes), the model loads again on the next call.
      await provider.release();
      const reloaded = await provider.embed({
        input: ["How to deploy applications on Kubernetes"]
      });
      expect(reloaded.vectors[0]).toEqual(vectors[0]);
      await provider.release();
    },
    60_000
  );

  it("keeps the model pinned in the fetch script", () => {
    const script = fs.readFileSync(
      path.resolve(__dirname, "../../scripts/fetch-models.mjs"),
      "utf8"
    );
    expect(script).toMatch(/revision: "[0-9a-f]{40}"/);
    expect(script.match(/"[0-9a-f]{64}"/g)).toHaveLength(4);
  });
});
