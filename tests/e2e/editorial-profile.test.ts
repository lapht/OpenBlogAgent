import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildServer } from "../../apps/server/src/app";
import { createApplication, type Application } from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";
import { fakeFetcher, fakeProvider } from "../mocks/autopilot-fakes";
import { isProfilePrompt, profileReply } from "../mocks/profile-replies";

const KEY = "profile-key";
const auth = { authorization: `Bearer ${KEY}` };
const fixtureDir = path.resolve(__dirname, "../fixtures/research");

describe("editorial profile from the wizard's settings (ADR-060)", () => {
  let dir: string;
  let application: Application;
  const closers: Array<() => Promise<unknown>> = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-profile-e2e-"));
  });

  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function start() {
    const article = fakeProvider();
    const profileCalls: string[] = [];
    const llm = {
      id: "fake",
      async generate(request: { prompt: string }) {
        if (!isProfilePrompt(request.prompt)) return article.generate(request);
        profileCalls.push(request.prompt);
        // The subjects are the list right after their heading.
        const names = request.prompt
          .split("Subjects of the blog")[1]!
          .split("\n\n")[0]!
          .split("\n")
          .slice(1)
          .map((line) => line.replace(/^- /, ""));
        const italian = request.prompt.includes("Italian (it)");
        return {
          text: profileReply(names, { language: italian ? "it" : "en" }),
          model: "fake",
          usage: { totalTokens: 10 }
        };
      }
    };
    const environment = {
      OPENBLOG_MEMORY_DB_PATH: path.join(dir, "memory.db"),
      OPENBLOG_OUTPUT_DIR: path.join(dir, "out"),
      OPENBLOG_DATA_DIR: path.join(dir, "data"),
      OPENBLOG_LOG_LEVEL: "fatal",
      OPENBLOG_TAXONOMY_CATEGORIES: "News",
      OPENBLOG_RESEARCH_SOURCES_FILE: path.join(fixtureDir, "sources.yaml"),
      OPENBLOG_EMBEDDINGS_PROVIDER: "none",
      OPENBLOG_QUALITY_MIN_WORDS: "1",
      OPENBLOG_QUALITY_MIN_H2: "0",
      OPENBLOG_QUALITY_MIN_OUTLINE_COVERAGE: "0",
      OPENBLOG_QUALITY_MIN_EDIT_RATIO: "0.0001",
      OPENBLOG_QUALITY_MAX_EDIT_RATIO: "10000",
      OPENBLOG_QUALITY_MAX_ATTEMPTS: "0"
    };
    application = await createApplication(loadEnv(environment), {
      environment,
      llm: llm as never,
      fetcher: fakeFetcher()
    });
    closers.push(() => application.dispose());
    const server = await buildServer({ application, apiKey: KEY, dashboardRoot: false });
    closers.push(() => server.close());
    return { server, profileCalls };
  }

  const save = (server: Awaited<ReturnType<typeof start>>["server"], changes: object) =>
    server.inject({ method: "PUT", url: "/settings", headers: auth, payload: { changes } });

  it("stores the profile at the first check, shows it, and rebuilds it when the subjects change", async () => {
    const { server, profileCalls } = await start();
    expect(
      (await server.inject({ method: "GET", url: "/profile", headers: auth })).json()
    ).toMatchObject({ state: "no_subjects", profile: null });

    // What the wizard's first step saves.
    expect(
      (
        await save(server, {
          OPENBLOG_CONTENT_LANGUAGE: "it",
          OPENBLOG_SUBJECTS: "Fotografia analogica\nRegistrazione in casa",
          OPENBLOG_EXCLUDED_SUBJECTS: "politica",
          OPENBLOG_AUTOPILOT: "true",
          OPENBLOG_PUBLICATION_POLICY: "publish_if_gate_passes"
        })
      ).statusCode
    ).toBe(200);
    await application.refresh();
    expect(
      (await server.inject({ method: "GET", url: "/profile", headers: auth })).json()
    ).toMatchObject({ state: "missing" });

    const outcome = await application.scheduler!.runOnce({ collect: true });

    const body = (await server.inject({ method: "GET", url: "/profile", headers: auth })).json();
    expect(body).toMatchObject({ state: "current", excluded: ["politica"], language: "it" });
    expect(body.profile.version).toBe(1);
    expect(body.profile.profile.subjects.map((subject: { name: string }) => subject.name)).toEqual([
      "Fotografia analogica",
      "Registrazione in casa"
    ]);
    expect(profileCalls[0]).toContain("- politica");
    // The run the autopilot started has the profile's audience and tone (none were configured).
    expect(outcome.status).toBe("ran");
    const workflowId = (outcome as { result: { workflowId: string } }).result.workflowId;
    expect((await application.getRunArticle(workflowId))!.brief).toMatchObject({
      audience: "Appassionati curiosi",
      tone: "Amichevole"
    });

    // Nothing changed: no new version.
    await application.scheduler!.runOnce();
    expect(profileCalls).toHaveLength(1);

    await save(server, { OPENBLOG_SUBJECTS: "Fotografia analogica" });
    await application.refresh();
    expect(
      (await server.inject({ method: "GET", url: "/profile", headers: auth })).json()
    ).toMatchObject({ state: "settings_changed" });
    await application.scheduler!.runOnce();
    const rebuilt = (await server.inject({ method: "GET", url: "/profile", headers: auth })).json();
    expect(rebuilt).toMatchObject({ state: "current", profile: { version: 2 } });
    expect(rebuilt.profile.profile.subjects).toHaveLength(1);

    const regenerated = await server.inject({
      method: "POST",
      url: "/profile/regenerate",
      headers: auth
    });
    expect(regenerated.statusCode).toBe(200);
    expect(regenerated.json()).toMatchObject({ profile: { version: 3, reason: "requested" } });
  });

  it("refuses to rebuild without subjects", async () => {
    const { server } = await start();
    const response = await server.inject({
      method: "POST",
      url: "/profile/regenerate",
      headers: auth
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: "no_subjects" });
    expect((await server.inject({ method: "GET", url: "/profile" })).statusCode).toBe(401);
  });
});
