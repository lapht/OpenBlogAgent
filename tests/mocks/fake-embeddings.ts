/**
 * Deterministic embeddings: one dimension per concept, where synonyms share a concept, so a
 * paraphrase gets (nearly) the same vector as the original. Records every call.
 */
const CONCEPTS: string[][] = [
  ["kubernetes", "k8s"],
  ["deploy", "deploying", "deployment", "ship", "shipping"],
  ["app", "apps", "application", "applications", "service", "services"],
  ["sourdough", "bread", "loaf"],
  ["bake", "baking", "baked"],
  ["guide", "how", "tutorial", "walkthrough"]
];
const DIMENSIONS = CONCEPTS.length + 8;

export function fakeEmbeddings(id = "fake") {
  const calls: string[][] = [];
  return {
    calls,
    provider: {
      id,
      async embed(request: { input: string[] }) {
        calls.push([...request.input]);
        return { vectors: request.input.map(vectorOf), model: "fake-embed" };
      }
    }
  };
}

function vectorOf(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (word.length < 3 && word !== "k8s") continue;
    const concept = CONCEPTS.findIndex((words) => words.includes(word));
    if (concept >= 0) vector[concept]! += 1;
    else {
      // Other words spread over the remaining dimensions, so unrelated texts stay apart.
      let hash = 0;
      for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % 9973;
      vector[CONCEPTS.length + (hash % 8)]! += 0.15;
    }
  }
  return vector;
}
