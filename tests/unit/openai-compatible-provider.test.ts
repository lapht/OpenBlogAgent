import { afterEach, describe, expect, it, vi } from "vitest";

import { OpenAICompatibleProvider } from "../../packages/providers/src/openai-compatible";
import type { ProviderError } from "../../packages/providers/src/types";

describe("OpenAICompatibleProvider", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const stub = (body: unknown, init?: ResponseInit) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), init));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };
  const sent = (fetchMock: ReturnType<typeof vi.fn>) => {
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    return {
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(init.body as string) as Record<string, unknown>
    };
  };

  it("posts a chat completion with the configured model, key and extra headers", async () => {
    const fetchMock = stub({
      model: "gpt-4o-mini-2024",
      choices: [{ message: { content: "hi" } }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }
    });
    const provider = new OpenAICompatibleProvider({
      baseUrl: "https://api.example.com/v1/",
      apiKey: "sk-1",
      model: "gpt-4o-mini",
      headers: { "OpenAI-Organization": "org-1" }
    });

    const result = await provider.generate({
      prompt: "p",
      system: "s",
      maxTokens: 10,
      temperature: 0.2
    });

    const request = sent(fetchMock);
    expect(request.url).toBe("https://api.example.com/v1/chat/completions");
    expect(request.headers).toMatchObject({
      Authorization: "Bearer sk-1",
      "OpenAI-Organization": "org-1"
    });
    expect(request.body).toEqual({
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: "s" },
        { role: "user", content: "p" }
      ],
      max_tokens: 10,
      temperature: 0.2
    });
    // No cost reported: the budget falls back to tokens (ADR-026).
    expect(result).toEqual({
      text: "hi",
      model: "gpt-4o-mini-2024",
      usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5, cost: undefined }
    });
  });

  it("sends no Authorization header to a local server without a key", async () => {
    const fetchMock = stub({ choices: [{ message: { content: "ok" } }] });
    await new OpenAICompatibleProvider({
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "m"
    }).generate({ prompt: "p" });
    expect(sent(fetchMock).headers).not.toHaveProperty("Authorization");
  });

  it("prefers the per-call model and reports a cost when the endpoint includes one", async () => {
    const fetchMock = stub({
      choices: [{ message: { content: "ok" } }],
      usage: { total_tokens: 1, cost: 0.002 }
    });
    const result = await new OpenAICompatibleProvider({
      baseUrl: "http://x/v1",
      model: "default"
    }).generate({ prompt: "p", model: "step-model" });
    expect(sent(fetchMock).body.model).toBe("step-model");
    expect(result.usage?.cost).toBe(0.002);
  });

  it("fails without a model, without calling the endpoint", async () => {
    const fetchMock = stub({});
    await expect(
      new OpenAICompatibleProvider({ baseUrl: "http://x/v1" }).generate({ prompt: "p" })
    ).rejects.toMatchObject({ kind: "auth", retryable: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the key and header values out of error details", async () => {
    stub({ error: "bad key sk-secret for tenant hdr-secret" }, { status: 401 });
    const error = (await new OpenAICompatibleProvider({
      baseUrl: "http://x/v1",
      apiKey: "sk-secret",
      model: "m",
      headers: { "api-key": "hdr-secret" }
    })
      .generate({ prompt: "p" })
      .catch((caught: unknown) => caught)) as ProviderError;
    expect(error.kind).toBe("auth");
    expect(error.message).not.toContain("sk-secret");
    expect(error.message).not.toContain("hdr-secret");
  });

  it("returns embeddings in input order", async () => {
    const fetchMock = stub({
      model: "emb",
      data: [
        { index: 1, embedding: [0, 1] },
        { index: 0, embedding: [1, 0] }
      ],
      usage: { prompt_tokens: 4, total_tokens: 4 }
    });
    const result = await new OpenAICompatibleProvider({
      baseUrl: "http://x/v1",
      model: "chat",
      embeddingModel: "emb"
    }).embed({ input: ["a", "b"] });

    expect(sent(fetchMock).url).toBe("http://x/v1/embeddings");
    expect(sent(fetchMock).body).toEqual({ input: ["a", "b"], model: "emb" });
    expect(result.vectors).toEqual([
      [1, 0],
      [0, 1]
    ]);
  });

  it("rejects an embeddings reply with a missing vector", async () => {
    stub({ data: [{ index: 0, embedding: [1] }] });
    await expect(
      new OpenAICompatibleProvider({ baseUrl: "http://x/v1", model: "m" }).embed({
        input: ["a", "b"]
      })
    ).rejects.toMatchObject({ kind: "invalid_response" });
  });
});
