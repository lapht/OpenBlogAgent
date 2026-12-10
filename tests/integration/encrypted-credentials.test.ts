import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Writable } from "node:stream";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildServer } from "../../apps/server/src/app";
import { runCli } from "../../apps/cli/src/run";
import {
  createApplication,
  openSettings,
  secretsKeyPath,
  type Application
} from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";
import { createPinoLogger } from "../../packages/logger/src";
import {
  decryptSecret,
  encryptSecret,
  generateSecretsKey,
  parseSecretsKey,
  SecretsKeyError
} from "../../packages/storage/src";
import { routedProvider } from "../mocks/routed-provider";

const TOKEN = "sk-or-PLAINTEXT-credential-0123456789";
const OTHER = "sk-or-SECOND-credential-9876543210";

describe("encrypted credentials", () => {
  let dir: string;
  const open: Array<{ dispose?(): Promise<void>; close?(): Promise<unknown> }> = [];

  const baseEnv = (extra: Record<string, string> = {}) => ({
    OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
    OPENBLOG_MEMORY_DB_PATH: path.join(dir, "data", "memory.db"),
    OPENBLOG_LOG_LEVEL: "fatal",
    ...extra
  });

  const cli = async (argv: string[], environment = baseEnv(), stdin = "") => {
    const out: string[] = [];
    const code = await runCli({
      argv,
      env: environment,
      stdout: (text) => out.push(text),
      stderr: (text) => out.push(text),
      readStdin: async () => stdin
    });
    return { code, out: out.join("\n") };
  };

  async function withSettings<T>(
    fn: (settings: Awaited<ReturnType<typeof openSettings>>["settings"]) => T,
    environment = baseEnv()
  ): Promise<T> {
    const handle = await openSettings(loadEnv(environment), environment);
    try {
      return fn(handle.settings);
    } finally {
      await handle.close();
    }
  }

  /** Everything SQLite wrote: the database and its WAL. */
  const databaseBytes = () =>
    ["", "-wal", "-shm"]
      .map((suffix) => path.join(dir, "data", `memory.db${suffix}`))
      .filter((file) => existsSync(file))
      .map((file) => readFileSync(file).toString("latin1"))
      .join("");

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "openblog-secrets-"));
  });

  afterEach(async () => {
    for (const item of open.splice(0)) {
      await item.close?.();
      await item.dispose?.();
    }
    rmSync(dir, { force: true, recursive: true });
  });

  describe("AES-256-GCM", () => {
    it("round-trips, with a fresh IV per value", () => {
      const key = generateSecretsKey();
      const a = encryptSecret("OPENROUTER_API_KEY", TOKEN, key);
      const b = encryptSecret("OPENROUTER_API_KEY", TOKEN, key);
      expect(a.iv).not.toBe(b.iv);
      expect(a.ciphertext).not.toContain(TOKEN);
      expect(decryptSecret("OPENROUTER_API_KEY", a, key)).toBe(TOKEN);
    });

    it("detects tampering, a wrong key and a value moved to another name", () => {
      const key = generateSecretsKey();
      const value = encryptSecret("OPENROUTER_API_KEY", TOKEN, key);
      const flipped = Buffer.from(value.ciphertext, "base64");
      flipped[0] ^= 1;
      expect(() =>
        decryptSecret(
          "OPENROUTER_API_KEY",
          { ...value, ciphertext: flipped.toString("base64") },
          key
        )
      ).toThrow(SecretsKeyError);
      expect(() => decryptSecret("OPENROUTER_API_KEY", value, generateSecretsKey())).toThrow(
        /cannot be decrypted/
      );
      expect(() => decryptSecret("OPENBLOG_GHOST_ADMIN_API_KEY", value, key)).toThrow(
        SecretsKeyError
      );
    });

    it("accepts only a 32-byte base64 key", () => {
      expect(parseSecretsKey(generateSecretsKey().toString("base64"), "x")).toHaveLength(32);
      expect(() => parseSecretsKey("c2hvcnQ=", "OPENBLOG_SECRETS_KEY")).toThrow(/32 bytes/);
    });
  });

  it("generates secret.key (0600) on first start and never stores plaintext", async () => {
    await withSettings((settings) =>
      settings.setSecret("OPENROUTER_API_KEY", TOKEN, { author: "cli" })
    );
    const keyFile = secretsKeyPath(loadEnv(baseEnv()));
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    const bytes = databaseBytes();
    expect(bytes.length).toBeGreaterThan(0);
    expect(bytes).not.toContain(TOKEN);
    expect(bytes).not.toContain(TOKEN.slice(6, 20));
  });

  it("uses a credential set at runtime in the next run, without a restart", async () => {
    const llm = routedProvider({
      planner: [JSON.stringify(["A", "B", "C"])],
      writer: ["Body"],
      editor: [JSON.stringify({ editedText: "Body", changesSummary: "ok" })],
      seo: [
        JSON.stringify({
          title: "T",
          metaDescription: "D",
          slug: "t",
          h1: "T",
          headings: [{ level: "H2", text: "A" }]
        })
      ],
      classification: [JSON.stringify({ category: "News", tags: [] })]
    });
    const environment = baseEnv();
    const app: Application = await createApplication(loadEnv(environment), { environment, llm });
    open.push(app);
    expect(
      app.settings!.configFor(app.settings!.activeVersion()).OPENROUTER_API_KEY
    ).toBeUndefined();

    const { version } = app.settings!.setSecret("OPENROUTER_API_KEY", TOKEN, { author: "api" });
    await app.refresh();
    expect(app.settings!.activeVersion()).toBe(version.id);
    expect(app.settings!.configFor(version.id).OPENROUTER_API_KEY).toBe(TOKEN);
    expect(app.settings!.history()[0]!.settings).toEqual({});
    expect(app.settings!.history()[0]!.note).toBe("credential OPENROUTER_API_KEY set");
  });

  it("lets an environment variable win and lock the credential", async () => {
    const environment = baseEnv({ OPENROUTER_API_KEY: OTHER });
    await withSettings((settings) => {
      expect(() => settings.setSecret("OPENROUTER_API_KEY", TOKEN, { author: "cli" })).toThrow(
        /locked/
      );
      expect(settings.secretStatus().find((s) => s.name === "OPENROUTER_API_KEY")).toEqual({
        name: "OPENROUTER_API_KEY",
        set: true,
        source: "env",
        updatedAt: null
      });
    }, environment);
  });

  describe("CLI", () => {
    it("sets from stdin, lists status only, clears, and never prints a value", async () => {
      const set = await cli(
        ["secrets", "set", "OPENROUTER_API_KEY", "--json"],
        baseEnv(),
        `${TOKEN}\n`
      );
      expect(set.code).toBe(0);
      expect(set.out).not.toContain(TOKEN);
      expect(JSON.parse(set.out).secret).toMatchObject({ set: true, source: "stored" });

      for (const argv of [
        ["secrets", "list"],
        ["secrets", "list", "--json"],
        ["config", "show"],
        ["config", "show", "--json"],
        ["config", "history", "--json"],
        ["config", "export"]
      ]) {
        const result = await cli(argv);
        expect(result.code, argv.join(" ")).toBe(0);
        expect(result.out, argv.join(" ")).not.toContain(TOKEN);
      }
      expect((await cli(["config", "show"])).out).toMatch(
        /OPENROUTER_API_KEY\s+stored\s+credential\s+\(set\)/
      );

      const cleared = await cli(["secrets", "clear", "OPENROUTER_API_KEY", "--json"]);
      expect(JSON.parse(cleared.out).secret).toMatchObject({ set: false, source: null });
    });

    it("refuses an unknown or non-credential name without echoing the value", async () => {
      const result = await cli(["secrets", "set", "OPENBLOG_PORT", TOKEN]);
      expect(result.code).toBe(1);
      expect(result.out).toMatch(/not a credential/);
      expect(result.out).not.toContain(TOKEN);
    });

    it("rotates the key and keeps every credential usable", async () => {
      await cli(["secrets", "set", "OPENROUTER_API_KEY", TOKEN]);
      await cli(["secrets", "set", "OPENBLOG_GHOST_ADMIN_API_KEY", OTHER]);
      const keyFile = secretsKeyPath(loadEnv(baseEnv()));
      const before = readFileSync(keyFile, "utf8");

      const rotated = await cli(["secrets", "rotate-key", "--json"]);
      expect(rotated.code).toBe(0);
      expect(JSON.parse(rotated.out)).toMatchObject({ count: 2 });
      expect(readFileSync(keyFile, "utf8")).not.toBe(before);
      expect(existsSync(`${keyFile}.new`)).toBe(false);

      const values = await withSettings((settings) => settings.configFor(null));
      expect(values.OPENROUTER_API_KEY).toBe(TOKEN);
      expect(values.OPENBLOG_GHOST_ADMIN_API_KEY).toBe(OTHER);
    });

    it("rotates an environment key only to the key the operator gives", async () => {
      const key = generateSecretsKey().toString("base64");
      const next = generateSecretsKey().toString("base64");
      await cli(
        ["secrets", "set", "OPENROUTER_API_KEY", TOKEN],
        baseEnv({ OPENBLOG_SECRETS_KEY: key })
      );
      const refused = await cli(["secrets", "rotate-key"], baseEnv({ OPENBLOG_SECRETS_KEY: key }));
      expect(refused.code).toBe(1);
      expect(refused.out).toMatch(/OPENBLOG_SECRETS_NEW_KEY/);

      const rotated = await cli(
        ["secrets", "rotate-key"],
        baseEnv({ OPENBLOG_SECRETS_KEY: key, OPENBLOG_SECRETS_NEW_KEY: next })
      );
      expect(rotated.code).toBe(0);
      const values = await withSettings(
        (settings) => settings.configFor(null),
        baseEnv({ OPENBLOG_SECRETS_KEY: next })
      );
      expect(values.OPENROUTER_API_KEY).toBe(TOKEN);
    });
  });

  describe("startup", () => {
    it("fails with an actionable message when the key is missing", async () => {
      await cli(["secrets", "set", "OPENROUTER_API_KEY", TOKEN]);
      rmSync(secretsKeyPath(loadEnv(baseEnv())));
      const environment = baseEnv();
      await expect(createApplication(loadEnv(environment), { environment })).rejects.toThrow(
        /no secrets key: restore .*secret\.key/
      );
    });

    it("fails with an actionable message when the key is wrong", async () => {
      await cli(["secrets", "set", "OPENROUTER_API_KEY", TOKEN]);
      writeFileSync(secretsKeyPath(loadEnv(baseEnv())), generateSecretsKey().toString("base64"));
      const environment = baseEnv();
      await expect(createApplication(loadEnv(environment), { environment })).rejects.toThrow(
        /does not decrypt the stored credentials \(OPENROUTER_API_KEY\)/
      );
      const wrongEnv = baseEnv({ OPENBLOG_SECRETS_KEY: generateSecretsKey().toString("base64") });
      await expect(createApplication(loadEnv(wrongEnv), { environment: wrongEnv })).rejects.toThrow(
        /OPENBLOG_SECRETS_KEY does not decrypt/
      );
    });

    it("resets the stored credentials when the key is lost", async () => {
      await cli(["secrets", "set", "OPENROUTER_API_KEY", TOKEN]);
      rmSync(secretsKeyPath(loadEnv(baseEnv())));
      expect((await cli(["secrets", "list"])).code).toBe(1);
      const reset = await cli(["secrets", "reset", "--json"]);
      expect(JSON.parse(reset.out)).toMatchObject({ count: 1 });
      const listed = await cli(["secrets", "list", "--json"]);
      expect(listed.code).toBe(0);
      expect(JSON.parse(listed.out).secrets).toContainEqual(
        expect.objectContaining({ name: "OPENROUTER_API_KEY", set: false })
      );
    });

    it("recovers from a rotation interrupted before the key file was renamed", async () => {
      await cli(["secrets", "set", "OPENROUTER_API_KEY", TOKEN]);
      const keyFile = secretsKeyPath(loadEnv(baseEnv()));
      const oldKey = readFileSync(keyFile, "utf8");
      await cli(["secrets", "rotate-key"]);
      // Simulate the crash: the database has the new ciphertext, secret.key still the old key.
      const newKey = readFileSync(keyFile, "utf8");
      writeFileSync(`${keyFile}.new`, newKey);
      writeFileSync(keyFile, oldKey);
      const values = await withSettings((settings) => settings.configFor(null));
      expect(values.OPENROUTER_API_KEY).toBe(TOKEN);
      expect(readFileSync(keyFile, "utf8")).toBe(newKey);
    });
  });

  describe("HTTP API", () => {
    async function server() {
      const environment = baseEnv();
      const app = await createApplication(loadEnv(environment), { environment });
      const http = await buildServer({ application: app, apiKey: "k" });
      open.push(http);
      return http;
    }
    const auth = { authorization: "Bearer k" };

    it("is write-only: set, replace and clear return status, never the value", async () => {
      const http = await server();
      for (const value of [TOKEN, OTHER]) {
        const put = await http.inject({
          method: "PUT",
          url: "/settings/secrets/OPENROUTER_API_KEY",
          headers: auth,
          payload: { value }
        });
        expect(put.statusCode).toBe(200);
        expect(put.body).not.toContain(value);
        expect(put.json()).toMatchObject({
          name: "OPENROUTER_API_KEY",
          set: true,
          source: "stored"
        });
      }
      const list = await http.inject({ method: "GET", url: "/settings/secrets", headers: auth });
      expect(list.body).not.toContain(OTHER);
      expect(list.json().secrets).toContainEqual(
        expect.objectContaining({ name: "OPENROUTER_API_KEY", set: true })
      );
      const spec = await http.inject({ method: "GET", url: "/openapi.json" });
      expect(spec.body).not.toContain(OTHER);

      const removed = await http.inject({
        method: "DELETE",
        url: "/settings/secrets/OPENROUTER_API_KEY",
        headers: auth
      });
      expect(removed.json()).toMatchObject({ set: false, source: null });
    });

    it("rejects bad names and unauthenticated calls without echoing the value", async () => {
      const http = await server();
      const bad = await http.inject({
        method: "PUT",
        url: "/settings/secrets/OPENBLOG_PORT",
        headers: auth,
        payload: { value: TOKEN }
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.body).not.toContain(TOKEN);
      const anonymous = await http.inject({
        method: "PUT",
        url: "/settings/secrets/OPENROUTER_API_KEY",
        payload: { value: TOKEN }
      });
      expect(anonymous.statusCode).toBe(401);
      expect(anonymous.body).not.toContain(TOKEN);
    });
  });

  it("redacts secret-bearing keys in logs", () => {
    let output = "";
    const logger = createPinoLogger({
      destination: new Writable({
        write(chunk, _encoding, done) {
          output += String(chunk);
          done();
        }
      })
    });
    logger.info(
      {
        OPENBLOG_SECRETS_KEY: TOKEN,
        OPENROUTER_API_KEY: TOKEN,
        nested: { secretValue: TOKEN, ciphertext: TOKEN, OPENBLOG_GHOST_ADMIN_API_KEY: TOKEN }
      },
      "probe"
    );
    expect(output).toContain("probe");
    expect(output).not.toContain(TOKEN);
  });
});
