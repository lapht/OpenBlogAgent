import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  ProviderError,
  type EmbeddingProvider,
  type EmbedRequest,
  type EmbedResult
} from "../types";

/** The multilingual sentence-embedding model shipped in the image (ADR-055). */
export const LOCAL_EMBEDDING_MODEL = "paraphrase-multilingual-MiniLM-L12-v2";
/** Tokens embedded per text; the model was trained on 128, longer input adds little. */
const MAX_TOKENS = 128;
const MODEL_FILES = ["model_quantized.onnx", "tokenizer.json", "tokenizer_config.json"];
/** The model is released after this long without a call, so an idle server stays small. */
const DEFAULT_IDLE_RELEASE_MS = 5 * 60_000;

/**
 * The model directory when the configuration names none: `OPENBLOG_EMBEDDINGS_MODEL_DIR` of the
 * process (the image sets it; the test suite points it nowhere so workers do not each load the
 * model), else where `npm run models:fetch` puts it in a source checkout.
 */
export function defaultLocalModelDir(): string {
  const fromEnvironment = process.env.OPENBLOG_EMBEDDINGS_MODEL_DIR?.trim();
  if (fromEnvironment) return fromEnvironment;
  // dist/local (or src/local) → the repository or image root.
  return path.resolve(__dirname, "../../../..", "models", LOCAL_EMBEDDING_MODEL);
}

/** Whether the model files are present, so a missing model is a configuration fact, not a crash. */
export function localModelAvailable(modelDir: string): boolean {
  return MODEL_FILES.every((file) => existsSync(path.join(modelDir, file)));
}

interface Tensor {
  dims: readonly number[];
  data: Float32Array;
}
interface Session {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, Tensor>>;
  release(): Promise<void>;
}
interface Encoder {
  encode(text: string): { ids: number[]; attention_mask: number[] };
}
interface Runtime {
  Tensor: new (type: "int64", data: BigInt64Array, dims: number[]) => unknown;
  session: Session;
  tokenizer: Encoder;
}
type TokenizerModule = { Tokenizer: new (tokenizer: object, config: object) => Encoder };

/**
 * The tokenizer package is ESM only. Node 22 (the image, CI) loads it with `require`; older Node
 * needs a real dynamic import, which TypeScript would otherwise compile to `require`.
 */
async function loadTokenizerModule(): Promise<TokenizerModule> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("@huggingface/tokenizers") as TokenizerModule;
  } catch (error) {
    if ((error as { code?: string }).code !== "ERR_REQUIRE_ESM") throw error;
    const importEsm = new Function("specifier", "return import(specifier)") as (
      specifier: string
    ) => Promise<TokenizerModule>;
    return importEsm("@huggingface/tokenizers");
  }
}

async function loadRuntime(modelDir: string): Promise<Runtime> {
  // Loaded on first use only: commands that never embed do not pay for the native library.
  // ONNX Runtime would otherwise send usage telemetry to Microsoft; nothing leaves this machine.
  process.env.ORT_DISABLE_TELEMETRY = "1";
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ort = require("onnxruntime-node") as {
    Tensor: Runtime["Tensor"];
    InferenceSession: {
      create(file: string, options: Record<string, unknown>): Promise<Session>;
    };
  };
  const { Tokenizer } = await loadTokenizerModule();
  const read = (file: string) => readFileSync(path.join(modelDir, file), "utf8");
  const tokenizer = new Tokenizer(
    JSON.parse(read("tokenizer.json")) as object,
    JSON.parse(read("tokenizer_config.json")) as object
  );
  // One thread: a few short texts per run need no more, and a small server stays responsive.
  const session = await ort.InferenceSession.create(path.join(modelDir, "model_quantized.onnx"), {
    intraOpNumThreads: 1,
    interOpNumThreads: 1
  });
  return { Tensor: ort.Tensor, session, tokenizer };
}

/**
 * Sentence embeddings computed in the process on the CPU (onnxruntime): no service, no key, no
 * network. Mean pooling over the tokens and L2 normalization, as the model was trained. The model
 * loads on first use (about a second, ~350 MB of memory) and is released after a few idle minutes.
 */
export class LocalEmbeddingProvider implements EmbeddingProvider {
  public readonly id = "local";
  private readonly modelDir: string;
  private readonly idleReleaseMs: number;
  private runtimePromise?: Promise<Runtime>;
  private idleTimer?: NodeJS.Timeout;
  private busy = 0;

  constructor(config: { modelDir?: string; idleReleaseMs?: number } = {}) {
    this.modelDir = config.modelDir ?? defaultLocalModelDir();
    this.idleReleaseMs = config.idleReleaseMs ?? DEFAULT_IDLE_RELEASE_MS;
  }

  async embed(request: EmbedRequest): Promise<EmbedResult> {
    this.busy += 1;
    clearTimeout(this.idleTimer);
    try {
      const runtime = await this.runtime();
      const vectors: number[][] = [];
      for (const text of request.input) {
        if (request.signal?.aborted) throw request.signal.reason ?? new Error("aborted");
        vectors.push(await this.embedOne(runtime, text));
      }
      return { vectors, model: LOCAL_EMBEDDING_MODEL };
    } finally {
      this.busy -= 1;
      if (this.busy === 0) this.scheduleRelease();
    }
  }

  /** Frees the model now (tests, shutdown); the next call loads it again. */
  async release(): Promise<void> {
    clearTimeout(this.idleTimer);
    const runtime = this.runtimePromise;
    this.runtimePromise = undefined;
    if (runtime) await (await runtime.catch(() => undefined))?.session.release();
  }

  private scheduleRelease(): void {
    this.idleTimer = setTimeout(() => void this.release(), this.idleReleaseMs);
    this.idleTimer.unref();
  }

  private runtime(): Promise<Runtime> {
    if (!localModelAvailable(this.modelDir)) {
      return Promise.reject(
        new ProviderError({
          kind: "invalid_response",
          message: `The local embeddings model is missing in ${this.modelDir}; run \`npm run models:fetch\` (the Docker image ships it)`,
          provider: this.id,
          retryable: false
        })
      );
    }
    if (!this.runtimePromise) {
      const loading = loadRuntime(this.modelDir);
      loading.catch(() => {
        if (this.runtimePromise === loading) this.runtimePromise = undefined;
      });
      this.runtimePromise = loading;
    }
    return this.runtimePromise;
  }

  private async embedOne(runtime: Runtime, text: string): Promise<number[]> {
    const encoding = runtime.tokenizer.encode(text);
    const ids = encoding.ids.slice(0, MAX_TOKENS);
    const mask = encoding.attention_mask.slice(0, MAX_TOKENS);
    const length = ids.length;
    const int64 = (values: number[]) => BigInt64Array.from(values, (value) => BigInt(value));
    const feeds: Record<string, unknown> = {
      input_ids: new runtime.Tensor("int64", int64(ids), [1, length]),
      attention_mask: new runtime.Tensor("int64", int64(mask), [1, length])
    };
    if (runtime.session.inputNames.includes("token_type_ids")) {
      feeds.token_type_ids = new runtime.Tensor("int64", new BigInt64Array(length), [1, length]);
    }
    const output = await runtime.session.run(feeds);
    const hidden = output[runtime.session.outputNames[0]!]!;
    const dimension = hidden.dims[2]!;
    const pooled = new Float64Array(dimension);
    let tokens = 0;
    for (let token = 0; token < length; token += 1) {
      if (!mask[token]) continue;
      tokens += 1;
      for (let index = 0; index < dimension; index += 1) {
        pooled[index]! += hidden.data[token * dimension + index]!;
      }
    }
    let norm = 0;
    for (let index = 0; index < dimension; index += 1) {
      pooled[index] = pooled[index]! / Math.max(tokens, 1);
      norm += pooled[index]! ** 2;
    }
    norm = Math.sqrt(norm) || 1;
    return Array.from(pooled, (value) => value / norm);
  }
}
