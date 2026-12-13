/**
 * Tests never reach the network: `fetch` to anything but this machine fails, so a feature that
 * calls a public API by default (Openverse cover images, ADR-066) is exercised offline and fails
 * fast unless the test stubs it. `vi.stubGlobal("fetch", …)` still replaces it, and
 * `vi.unstubAllGlobals()` brings this guard back.
 */
const realFetch = globalThis.fetch;
const LOCAL = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(href);
  if (LOCAL.has(url.hostname)) return realFetch(input, init);
  throw new TypeError(`Network access is disabled in tests: ${url.origin}`);
}) as typeof fetch;
