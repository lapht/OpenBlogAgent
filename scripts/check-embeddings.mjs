#!/usr/bin/env node
// Smoke check of the local embeddings (ADR-055), used by CI inside the image:
// a translation must be much closer than an unrelated text, and vectors must be deterministic.
import { createRequire } from "node:module";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const require = createRequire(import.meta.url);
const { LocalEmbeddingProvider } = require(join(root, "packages/providers/dist/index.js"));

const provider = new LocalEmbeddingProvider({
  modelDir: process.env.OPENBLOG_EMBEDDINGS_MODEL_DIR
});
const texts = [
  "How to deploy applications on Kubernetes",
  "Come distribuire applicazioni su Kubernetes",
  "Ricetta del pane con lievito madre"
];
const { vectors } = await provider.embed({ input: texts });
const again = await provider.embed({ input: [texts[0]] });
const cosine = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);
const translation = cosine(vectors[0], vectors[1]);
const unrelated = cosine(vectors[0], vectors[2]);
const deterministic = vectors[0].every((value, index) => value === again.vectors[0][index]);
console.log(
  JSON.stringify({ dimension: vectors[0].length, translation, unrelated, deterministic })
);
if (vectors[0].length !== 384 || translation < 0.7 || unrelated > 0.3 || !deterministic) {
  console.error("check-embeddings: unexpected result");
  process.exit(1);
}
