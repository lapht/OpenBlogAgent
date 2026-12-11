#!/usr/bin/env node
// Downloads the local embeddings model (ADR-055) into models/, pinned to a revision and checked
// against SHA-256 hashes. The Docker build runs it, so the image works offline; from source, run
// `npm run models:fetch` once. Files already present with the right hash are kept.
//   node scripts/fetch-models.mjs [target-dir]
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
export const MODEL = {
  name: "paraphrase-multilingual-MiniLM-L12-v2",
  // ONNX export of sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2 (Apache-2.0).
  repo: "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
  revision: "2c4055b12046f11709e9df2c122e59ffbdc2f900",
  files: {
    "onnx/model_quantized.onnx": "66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc",
    "tokenizer.json": "b60b6b43406a48bf3638526314f3d232d97058bc93472ff2de930d43686fa441",
    "tokenizer_config.json": "3f5961b9ac86288cccdb97f32fb848d6187c78e1603958c53f3ea1f296b7d8a2",
    "config.json": "05b570bff786faa5c4604152aa16f19f77ed6dfc31e47dd0f3dd987078693ac7"
  }
};

const target = process.argv[2] ?? join(root, "models", MODEL.name);
const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

mkdirSync(target, { recursive: true });
for (const [file, hash] of Object.entries(MODEL.files)) {
  const path = join(target, file.split("/").pop());
  if (existsSync(path) && sha256(readFileSync(path)) === hash) continue;
  const url = `https://huggingface.co/${MODEL.repo}/resolve/${MODEL.revision}/${file}`;
  let body;
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      body = Buffer.from(await response.arrayBuffer());
      break;
    } catch (error) {
      if (attempt >= 4) throw new Error(`fetch-models: ${url}: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
    }
  }
  if (sha256(body) !== hash) throw new Error(`fetch-models: ${file}: unexpected SHA-256`);
  writeFileSync(`${path}.part`, body);
  renameSync(`${path}.part`, path);
  console.log(`fetch-models: ${file} (${(body.length / 1e6).toFixed(1)} MB)`);
}
console.log(`fetch-models: ${MODEL.name} ready in ${target}`);
