import { describe, expect, it, vi } from "vitest";

import { ApiError, createApiClient } from "../../apps/dashboard/src/api";
import { escapeHtml, renderMarkdown } from "../../apps/dashboard/src/markdown";
import {
  availableActions,
  briefToFormValues,
  candidateSources,
  filterCandidates,
  parseBriefFields,
  changesBody,
  settingsDiff,
  sourceLabel,
  topicActions,
  versionChanges,
  formatCost,
  formatDuration,
  formatRelative,
  parseBriefForm,
  parseRoute,
  startPoller,
  statusTone
} from "../../apps/dashboard/src/state";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("dashboard API client", () => {
  const client = (fetchMock: ReturnType<typeof vi.fn>, key: string | null = "k-1") =>
    createApiClient({
      getKey: () => key ?? undefined,
      fetch: fetchMock as unknown as typeof fetch
    });

  it("sends the key as a Bearer token and JSON bodies", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ workflowId: "w1", status: "started" }, 202));
    await client(fetchMock).startRun({ topic: "T", minWords: 300 });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/runs");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({
      authorization: "Bearer k-1",
      "content-type": "application/json"
    });
    expect(JSON.parse(init.body as string)).toEqual({ topic: "T", minWords: 300 });
  });

  it("sends no Authorization header without a key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ name: "x", version: "1" }));
    await client(fetchMock, null).version();
    expect((fetchMock.mock.calls[0]![1] as RequestInit).headers).not.toHaveProperty(
      "authorization"
    );
  });

  it("maps every run action to its endpoint, with the dashboard as actor", async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(json({})));
    const api = client(fetchMock);
    await api.approve("a/b", "gate wrong");
    await api.approve("w");
    await api.reject("w", "off topic");
    await api.revise("w", "shorter");
    await api.resume("w", true);
    await api.getRunArticle("w");
    await api.queue();

    const calls = fetchMock.mock.calls.map(([url, init]) => [
      (init as RequestInit).method,
      url,
      (init as RequestInit).body ? JSON.parse((init as RequestInit).body as string) : undefined
    ]);
    expect(calls).toEqual([
      ["POST", "/runs/a%2Fb/approve", { approvedBy: "dashboard", overrideReason: "gate wrong" }],
      ["POST", "/runs/w/approve", { approvedBy: "dashboard" }],
      ["POST", "/runs/w/reject", { reason: "off topic", rejectedBy: "dashboard" }],
      ["POST", "/runs/w/revise", { feedback: "shorter", revisedBy: "dashboard" }],
      ["POST", "/runs/w/resume", { force: true }],
      ["GET", "/runs/w/article", undefined],
      ["GET", "/runs/queue", undefined]
    ]);
  });

  it("maps the backlog and scheduler calls to their endpoints", async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(json({ candidates: [] })));
    const api = client(fetchMock);
    await api.listTopics("accepted", 50);
    await api.listTopics();
    await api.collectTopics();
    await api.acceptTopic("c1", { tone: "calm" }, true);
    await api.acceptTopic("c1", {});
    await api.dropTopic("c1", "stale");
    await api.enrichTopic("c1");
    await api.generateTopic("c1", { minWords: 500 }, true);
    await api.scheduleStatus();
    await api.updateSettings({ A: "1", B: null }, "why");
    await api.rollbackSettings(3);
    await api.setSecret("OPENROUTER_API_KEY", "sk");
    await api.clearSecret("OPENROUTER_API_KEY");
    await api.testProvider("openai-compatible");
    await api.testPublisher("wordpress");
    await api.testSource({ type: "feed", url: "https://x.example/feed" });
    await api.testSource();
    await api.testNotification();

    const calls = fetchMock.mock.calls.map(([url, init]) => [
      (init as RequestInit).method,
      url,
      (init as RequestInit).body ? JSON.parse((init as RequestInit).body as string) : undefined
    ]);
    expect(calls).toEqual([
      ["GET", "/topics?limit=50&status=accepted", undefined],
      ["GET", "/topics?limit=200", undefined],
      ["POST", "/topics/collect", undefined],
      [
        "POST",
        "/topics/c1/accept",
        { acceptedBy: "dashboard", brief: { tone: "calm" }, useEnrichment: true }
      ],
      ["POST", "/topics/c1/accept", { acceptedBy: "dashboard" }],
      ["POST", "/topics/c1/drop", { droppedBy: "dashboard", reason: "stale" }],
      ["POST", "/topics/c1/enrich", undefined],
      ["POST", "/topics/c1/generate", { minWords: 500, force: true }],
      ["GET", "/schedule/status", undefined],
      ["PUT", "/settings", { changes: { A: "1", B: null }, note: "why" }],
      ["POST", "/settings/rollback/3", {}],
      ["PUT", "/settings/secrets/OPENROUTER_API_KEY", { value: "sk" }],
      ["DELETE", "/settings/secrets/OPENROUTER_API_KEY", undefined],
      ["POST", "/settings/test/provider/openai-compatible", undefined],
      ["POST", "/settings/test/publisher/wordpress", undefined],
      ["POST", "/settings/test/source", { type: "feed", url: "https://x.example/feed" }],
      ["POST", "/settings/test/source", undefined],
      ["POST", "/settings/test/notification", undefined]
    ]);
  });

  it("turns API errors into ApiError with the stable code", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(json({ error: "Too many runs", code: "queue_full" }, 429));
    const error = await client(fetchMock)
      .startRun({ topic: "T" })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 429, code: "queue_full", message: "Too many runs" });
  });

  it("keeps the per-field messages of a refused settings update", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        json({ error: "Invalid", code: "invalid_settings", fields: { A: "too small" } }, 400)
      );
    await expect(client(fetchMock).updateSettings({ A: "0" })).rejects.toMatchObject({
      code: "invalid_settings",
      fields: { A: "too small" }
    });
  });

  it("reports a server that does not answer as a network error", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(client(fetchMock).listRuns()).rejects.toMatchObject({
      status: 0,
      code: "network"
    });
  });

  it("marks every call as the dashboard's and signs in with a password", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ authenticated: false, claimed: true, setupCompleted: false }))
      .mockResolvedValueOnce(json({ authenticated: true, claimed: true, setupCompleted: false }));
    const api = client(fetchMock, null);
    expect(await api.session()).toMatchObject({ claimed: true });
    await api.login("a long password");
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe("/auth/login");
    expect(init.credentials).toBe("same-origin");
    expect((init.headers as Record<string, string>)["x-openblog-request"]).toBe("1");
    expect((init.headers as Record<string, string>).authorization).toBeUndefined();
    expect(JSON.parse(String(init.body))).toEqual({ password: "a long password" });
  });
});

describe("dashboard state", () => {
  const article = (gatePassed: boolean | null) => ({
    workflowId: "w",
    status: "needs_review",
    brief: null,
    quality: null,
    article: {
      title: "t",
      slug: "t",
      category: null,
      tags: [],
      markdown: "",
      seo: {},
      reviewState: "needs_review",
      gatePassed
    }
  });

  it("offers review actions only for stored articles waiting for a decision", () => {
    expect(availableActions({ status: "needs_review" }, article(false))).toEqual({
      resume: true,
      approve: true,
      approveNeedsOverride: true,
      reject: true,
      revise: true
    });
    expect(availableActions({ status: "awaiting_approval" }, article(true))).toMatchObject({
      approve: true,
      approveNeedsOverride: false
    });
    // Unknown gate result (older runs) needs an override, like the server requires.
    expect(
      availableActions({ status: "awaiting_approval" }, article(null)).approveNeedsOverride
    ).toBe(true);
    expect(availableActions({ status: "failed" }, null)).toEqual({
      resume: true,
      approve: false,
      approveNeedsOverride: false,
      reject: false,
      revise: false
    });
    for (const status of ["published", "rejected"]) {
      expect(Object.values(availableActions({ status }, null)).some(Boolean)).toBe(false);
    }
  });

  it("offers nothing while a run is queued or executing", () => {
    expect(Object.values(availableActions({ status: "running" }, null)).some(Boolean)).toBe(false);
    expect(availableActions({ status: "needs_review" }, article(true), true)).toMatchObject({
      resume: false,
      approve: false,
      reject: false,
      revise: false
    });
  });

  it("builds the run body from the form, leaving blank fields to the defaults", () => {
    expect(parseBriefForm({ topic: "  Rust  ", language: "", minWords: " " })).toEqual({
      ok: true,
      body: { topic: "Rust" }
    });
    expect(
      parseBriefForm({
        topic: "Rust",
        language: "it",
        audience: "devs",
        targetKeyword: "rust async",
        secondaryKeywords: "tokio, futures ,",
        minWords: "800",
        maxWords: "1200",
        notes: "no hype",
        sources: "https://a.example/x\n  http://b.example/y ",
        force: true
      })
    ).toEqual({
      ok: true,
      body: {
        topic: "Rust",
        language: "it",
        audience: "devs",
        targetKeyword: "rust async",
        secondaryKeywords: ["tokio", "futures"],
        minWords: 800,
        maxWords: 1200,
        notes: "no hype",
        sources: ["https://a.example/x", "http://b.example/y"],
        force: true
      }
    });
  });

  it("reports form errors per field", () => {
    const result = parseBriefForm({
      topic: "",
      language: "italiano!",
      minWords: "900",
      maxWords: "100",
      sources: "ftp://x.example/file"
    });
    expect(result).toEqual({
      ok: false,
      errors: {
        topic: expect.any(String),
        language: expect.any(String),
        maxWords: expect.any(String),
        sources: expect.any(String)
      }
    });
    expect(parseBriefForm({ topic: "x", minWords: "1.5" })).toMatchObject({
      ok: false,
      errors: { minWords: expect.any(String) }
    });
    expect(
      parseBriefForm({
        topic: "x",
        sources: Array.from({ length: 6 }, (_, i) => `https://s${i}.example`).join("\n")
      })
    ).toMatchObject({ ok: false, errors: { sources: "At most 5 pages" } });
  });

  it("parses brief fields without a topic, and turns a stored brief back into form values", () => {
    expect(parseBriefFields({ tone: " calm ", minWords: "400", sources: "" })).toEqual({
      ok: true,
      brief: { tone: "calm", minWords: 400 }
    });
    expect(parseBriefFields({ maxWords: "0" })).toMatchObject({ ok: false });
    const stored = {
      tone: "calm",
      minWords: 400,
      secondaryKeywords: ["a", "b"],
      sources: ["https://x.example", "https://y.example"]
    };
    const values = briefToFormValues(stored);
    expect(values).toEqual({
      tone: "calm",
      minWords: "400",
      secondaryKeywords: "a, b",
      sources: "https://x.example\nhttps://y.example"
    });
    // Round trip: what the form shows is what gets stored again.
    expect(parseBriefFields(values)).toEqual({ ok: true, brief: stored });
    expect(briefToFormValues(null)).toEqual({});
  });

  it("offers the backlog actions each candidate status allows", () => {
    expect(topicActions({ status: "new" })).toEqual({
      accept: true,
      drop: true,
      enrich: true,
      generate: true
    });
    expect(topicActions({ status: "dropped" })).toEqual({
      accept: true,
      drop: false,
      enrich: false,
      generate: false
    });
    expect(Object.values(topicActions({ status: "used" })).some(Boolean)).toBe(false);
  });

  it("filters candidates by status, source and score, best first", () => {
    const candidate = (id: string, status: string, source: string, score: number) =>
      ({ id, status, source, score }) as never;
    const all = [
      candidate("a", "new", "feed", 40),
      candidate("b", "new", "sitemap", 90),
      candidate("c", "accepted", "feed", 70)
    ];
    const ids = (filter: Parameters<typeof filterCandidates>[1]) =>
      filterCandidates(all, filter).map((item: { id: string }) => item.id);
    expect(ids({})).toEqual(["b", "c", "a"]);
    expect(ids({ status: "new" })).toEqual(["b", "a"]);
    expect(ids({ source: "feed" })).toEqual(["c", "a"]);
    expect(ids({ minScore: 50 })).toEqual(["b", "c"]);
    expect(candidateSources(all)).toEqual(["feed", "sitemap"]);
  });

  it("saves only real changes to runtime settings, empty meaning back to the default", () => {
    const field = (key: string, extra: Record<string, unknown> = {}) =>
      ({ key, kind: "runtime", locked: false, stored: null, ...extra }) as never;
    const fields = [
      field("A", { stored: "1" }),
      field("B"),
      field("C", { stored: "x" }),
      field("LOCKED", { locked: true }),
      field("BOOT", { kind: "bootstrap" }),
      field("SECRET", { kind: "credential" })
    ];
    const changes = settingsDiff(fields, {
      A: " 1 ",
      B: "2",
      C: "",
      LOCKED: "9",
      BOOT: "9",
      SECRET: "s",
      UNKNOWN: "1"
    });
    expect(changes).toEqual([
      { key: "B", from: null, to: "2" },
      { key: "C", from: "x", to: null }
    ]);
    expect(changesBody(changes)).toEqual({ B: "2", C: null });
    expect(settingsDiff(fields, { B: "" })).toEqual([]);
  });

  it("lists what each stored version changed", () => {
    const version = (id: number, settings: Record<string, string>) =>
      ({ id, createdAt: "", author: "dashboard", note: null, settings }) as never;
    expect(versionChanges(version(2, { A: "2", C: "3" }), version(1, { A: "1", B: "1" }))).toEqual([
      { key: "A", from: "1", to: "2" },
      { key: "B", from: "1", to: null },
      { key: "C", from: null, to: "3" }
    ]);
    expect(versionChanges(version(1, { A: "1" }), undefined)).toEqual([
      { key: "A", from: null, to: "1" }
    ]);
  });

  it("labels where a setting comes from", () => {
    expect(sourceLabel({ kind: "runtime", source: "env", locked: true })).toBe(
      "set by environment"
    );
    expect(sourceLabel({ kind: "runtime", source: "stored", locked: false })).toBe("stored");
    expect(sourceLabel({ kind: "runtime", source: "default", locked: false })).toBe("default");
    expect(sourceLabel({ kind: "bootstrap", source: "env", locked: true })).toBe("environment");
  });

  it("formats costs, durations, dates and status tones", () => {
    expect(formatCost(0)).toBe("–");
    expect(formatCost(0.0012)).toBe("$0.0012");
    expect(formatCost(1.234)).toBe("$1.23");
    expect(formatDuration("2026-01-01T00:00:00Z", "2026-01-01T00:00:02.500Z")).toBe("2.5 s");
    expect(formatDuration("2026-01-01T00:00:00Z", "2026-01-01T00:02:05Z")).toBe("2 min 5 s");
    expect(formatDuration("2026-01-01T00:00:00Z", null)).toBe("–");
    const now = new Date("2026-01-02T12:00:00Z");
    expect(formatRelative("2026-01-02T11:58:00Z", now)).toBe("2 min ago");
    expect(formatRelative("2026-01-02T09:00:00Z", now)).toBe("3 h ago");
    expect(formatRelative("2025-12-01T00:00:00Z", now)).toBe("2025-12-01");
    expect(statusTone("published")).toBe("ok");
    expect(statusTone("needs_review")).toBe("warn");
    expect(statusTone("running")).toBe("busy");
    expect(statusTone("budget_exceeded")).toBe("bad");
  });

  it("parses hash routes", () => {
    expect(parseRoute("")).toEqual({ name: "home" });
    expect(parseRoute("#/")).toEqual({ name: "home" });
    expect(parseRoute("#/setup")).toEqual({ name: "setup" });
    expect(parseRoute("#/setup/ai")).toEqual({ name: "setup", step: "ai" });
    expect(parseRoute("#/calendar")).toEqual({ name: "calendar" });
    expect(parseRoute("#/runs")).toEqual({ name: "runs" });
    expect(parseRoute("#/runs/new")).toEqual({ name: "new-run" });
    expect(parseRoute("#/topics")).toEqual({ name: "topics" });
    expect(parseRoute("#/settings")).toEqual({ name: "settings" });
    expect(parseRoute("#/runs/abc%20d")).toEqual({ name: "run", id: "abc d" });
    expect(parseRoute("#/elsewhere")).toEqual({ name: "not-found" });
  });

  it("polls until the tick says the run settled, without overlapping rounds", async () => {
    vi.useFakeTimers();
    try {
      let rounds = 0;
      const tick = vi.fn(async () => ++rounds < 3);
      startPoller({ intervalMs: 1000, tick });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(tick).toHaveBeenCalledTimes(3);

      const errors: unknown[] = [];
      const failing = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue(false);
      startPoller({ intervalMs: 1000, tick: failing, onError: (error) => errors.push(error) });
      await vi.advanceTimersByTimeAsync(5000);
      expect(failing).toHaveBeenCalledTimes(2);
      expect(errors).toHaveLength(1);

      const stopped = vi.fn(async () => true);
      const poller = startPoller({ intervalMs: 1000, tick: stopped });
      await vi.advanceTimersByTimeAsync(1000);
      poller.stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(stopped).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("dashboard Markdown preview", () => {
  it("renders citation links and the finishing of an article (ADR-064)", () => {
    const html = renderMarkdown(
      [
        "Latency fell [[1]](https://a.example/x)[[2]](https://b.example/y).",
        "",
        "<!-- openblog:finish -->",
        "",
        "1. [Edge caches \\[study\\]](https://a.example/x)"
      ].join("\n")
    );
    expect(html).toContain(
      '<a href="https://a.example/x" rel="noopener noreferrer" target="_blank">[1]</a>'
    );
    expect(html).toContain('target="_blank">[2]</a>');
    expect(html).toContain(">Edge caches [study]</a>");
    expect(html).not.toContain("openblog:finish");
  });

  it("renders the constructs articles use", () => {
    const html = renderMarkdown(
      [
        "# Title",
        "",
        "Intro with **bold**, *italic*, `code` and a [link](https://example.com/a?b=1&c=2).",
        "",
        "## Section",
        "",
        "- one",
        "- two",
        "",
        "1. first",
        "2. second",
        "",
        "> quoted",
        "",
        "```ts",
        "const a = 1 < 2;",
        "```",
        "",
        "| A | B |",
        "| --- | --- |",
        "| 1 | 2 |"
      ].join("\n")
    );
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain(
      '<a href="https://example.com/a?b=1&amp;c=2" rel="noopener noreferrer" target="_blank">link</a>'
    );
    expect(html).toContain("<ul><li>one</li><li>two</li></ul>");
    expect(html).toContain("<ol><li>first</li><li>second</li></ol>");
    expect(html).toContain("<blockquote><p>quoted</p></blockquote>");
    expect(html).toContain('<pre><code class="language-ts">const a = 1 &lt; 2;</code></pre>');
    expect(html).toContain("<th>A</th>");
    expect(html).toContain("<td>2</td>");
  });

  it.each([
    ["<script>alert(1)</script>", "<script"],
    ['<img src=x onerror="alert(1)">', "<img"],
    ["[click](javascript:alert(1))", "javascript:"],
    ["[click](data:text/html,<b>x</b>)", 'href="data:'],
    ['[x](https://a.example" onmouseover="alert(1))', 'onmouseover="'],
    ["`<b>` and **<i>bold</i>**", "<i>"],
    ["![pic](https://a.example/p.png)", "<img"]
  ])("keeps untrusted article content inert: %s", (markdown, forbidden) => {
    expect(renderMarkdown(markdown)).not.toContain(forbidden);
  });

  it("does not let emphasis reach into link addresses or code", () => {
    const html = renderMarkdown("[a](https://x.example/a_b_c) and `snake_case_name`");
    expect(html).toContain('href="https://x.example/a_b_c"');
    expect(html).toContain("<code>snake_case_name</code>");
    expect(html).not.toContain("<em>");
  });

  it("escapes every HTML special character", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;"
    );
  });
});
