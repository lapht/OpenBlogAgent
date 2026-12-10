import { describe, expect, it, vi } from "vitest";

import {
  createDefaultTextGenerationProvider,
  createProviderChain
} from "../../packages/providers/src";
import { ProviderError, type TextGenerationProvider } from "../../packages/providers/src/types";

const failing = (kind: ProviderError["kind"], retryable: boolean): TextGenerationProvider => ({
  id: "openrouter",
  generate: vi
    .fn()
    .mockRejectedValue(
      new ProviderError({ kind, message: `${kind} failure`, provider: "openrouter", retryable })
    )
});

const working = (): TextGenerationProvider => ({
  id: "ollama",
  generate: vi.fn().mockResolvedValue({ text: "from ollama", model: "llama3.1" })
});

describe("createDefaultTextGenerationProvider", () => {
  it("falls back to the secondary provider on retryable failures", async () => {
    const ollama = working();
    const provider = createDefaultTextGenerationProvider({
      openRouter: failing("server", true),
      ollama
    });

    await expect(provider.generate({ prompt: "hi" })).resolves.toMatchObject({
      text: "from ollama"
    });
    expect(ollama.generate).toHaveBeenCalledTimes(1);
  });

  it("does not fall back on auth errors", async () => {
    const ollama = working();
    const provider = createDefaultTextGenerationProvider({
      openRouter: failing("auth", false),
      ollama
    });

    await expect(provider.generate({ prompt: "hi" })).rejects.toMatchObject({ kind: "auth" });
    expect(ollama.generate).not.toHaveBeenCalled();
  });

  it("reports both failures when the fallback also fails", async () => {
    const provider = createDefaultTextGenerationProvider({
      openRouter: failing("rate_limited", true),
      ollama: {
        id: "ollama",
        generate: vi.fn().mockRejectedValue(new Error("connection refused"))
      }
    });

    await expect(provider.generate({ prompt: "hi" })).rejects.toThrow(
      /openrouter failed: rate_limited failure.*ollama failed: connection refused/
    );
  });

  it("uses ollama directly when OpenRouter is not configured", async () => {
    const ollama = working();
    const provider = createDefaultTextGenerationProvider({ ollama });

    await expect(provider.generate({ prompt: "hi" })).resolves.toMatchObject({ model: "llama3.1" });
  });

  it("sends no per-call model to the fallback provider", async () => {
    const ollama = working();
    const provider = createDefaultTextGenerationProvider({
      openRouter: failing("server", true),
      ollama
    });

    await provider.generate({ prompt: "hi", model: "vendor/model-x" });

    expect(ollama.generate).toHaveBeenCalledWith({ prompt: "hi", model: undefined });
  });

  it("passes the per-call model to a primary Ollama", async () => {
    const ollama = working();
    const provider = createDefaultTextGenerationProvider({ ollama });

    await provider.generate({ prompt: "hi", model: "qwen2.5" });

    expect(ollama.generate).toHaveBeenCalledWith({ prompt: "hi", model: "qwen2.5" });
  });
});

describe("createProviderChain", () => {
  const named = (id: string, impl: TextGenerationProvider["generate"]): TextGenerationProvider => ({
    id,
    generate: vi.fn(impl)
  });
  const unavailable = (id: string) =>
    named(id, () =>
      Promise.reject(
        new ProviderError({ kind: "server", message: `${id} down`, provider: id, retryable: true })
      )
    );

  it("walks the configured order with the same fallback rules", async () => {
    const third = named("ollama", () => Promise.resolve({ text: "ok", model: "llama" }));
    const chain = createProviderChain([
      unavailable("openai-compatible"),
      unavailable("openrouter"),
      third
    ]);

    await expect(chain.generate({ prompt: "hi", model: "x" })).resolves.toMatchObject({
      text: "ok"
    });
    expect(chain.id).toBe("openai-compatible+openrouter+ollama");
    expect(third.generate).toHaveBeenCalledWith({ prompt: "hi", model: undefined });
  });

  it("stops at a non-retryable error of a fallback and names every failure", async () => {
    const last = named("ollama", () => Promise.resolve({ text: "never", model: "m" }));
    const chain = createProviderChain([
      unavailable("openai-compatible"),
      named("openrouter", () =>
        Promise.reject(
          new ProviderError({
            kind: "auth",
            message: "bad key",
            provider: "openrouter",
            retryable: false
          })
        )
      ),
      last
    ]);

    await expect(chain.generate({ prompt: "hi" })).rejects.toThrow(
      /openai-compatible failed: openai-compatible down.*openrouter failed: bad key/
    );
    expect(last.generate).not.toHaveBeenCalled();
  });

  it("returns a single provider unchanged", () => {
    const only = unavailable("ollama");
    expect(createProviderChain([only])).toBe(only);
  });
});
