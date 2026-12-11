import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { checkProfile, createProfileAgent } from "../../packages/agents/src";
import { buildProfilePrompt } from "../../packages/agents/src/prompts/profile";
import { createProfileService, PROFILE_REFRESH_DAYS } from "../../packages/app/src";
import { loadEnv } from "../../packages/config/src";
import { logger } from "../../packages/logger/src";
import {
  createSQLiteMemoryService,
  type SQLiteMemoryServiceHandle
} from "../../packages/storage/src";
import { editorialProfileSchema, mentionsExcluded, parseSubjects } from "../../packages/types/src";
import { profileReply } from "../mocks/profile-replies";

const DAY = 86_400_000;

/** Replays replies in order (the last repeats); records prompts. */
function scripted(replies: Array<string | Error>, cost = 0.001) {
  const prompts: string[] = [];
  return {
    prompts,
    id: "fake",
    async generate(request: { prompt: string; model?: string }) {
      prompts.push(request.prompt);
      const reply = replies[Math.min(prompts.length, replies.length) - 1]!;
      if (reply instanceof Error) throw reply;
      return { text: reply, model: request.model ?? "fake", usage: { totalTokens: 50, cost } };
    }
  };
}

const input = {
  subjects: ["Analog photography", "Home recording"],
  excluded: ["politics"],
  language: "en",
  published: []
};

describe("profile agent (ADR-060)", () => {
  it("parses subjects one per line or comma, without repeats", () => {
    expect(parseSubjects(" Bread\nCoffee, bread ,\n\nTea ")).toEqual(["Bread", "Coffee", "Tea"]);
    expect(parseSubjects(undefined)).toEqual([]);
  });

  it("finds excluded subjects ignoring case and accents", () => {
    expect(mentionsExcluded("La Politica italiana", ["politica"])).toEqual(["politica"]);
    expect(mentionsExcluded("Caffè espresso", ["caffe"])).toEqual(["caffe"]);
    expect(mentionsExcluded("Film cameras", ["politics"])).toEqual([]);
  });

  it("validates the profile shape", () => {
    expect(editorialProfileSchema.safeParse(JSON.parse(profileReply(["A"]))).success).toBe(true);
    const bad = JSON.parse(profileReply(["A"]));
    bad.subjects[0].keywords = ["one"];
    expect(editorialProfileSchema.safeParse(bad).success).toBe(false);
  });

  it("re-prompts an invalid reply and keeps the owner's order, spelling, audience and tone", async () => {
    const provider = scripted([
      "not json",
      // A subject missing.
      profileReply(["Analog photography"]),
      profileReply(["home recording", "analog photography"])
    ]);

    const profile = await createProfileAgent(provider).run({
      ...input,
      audience: "Musicians on a budget"
    });

    expect(provider.prompts).toHaveLength(3);
    expect(provider.prompts[2]).toContain("missing subjects");
    expect(profile.subjects.map((subject) => subject.name)).toEqual(input.subjects);
    expect(profile.audience).toBe("Musicians on a budget");
    expect(profile.tone).toBe("Friendly");
  });

  it("never keeps a keyword that mentions an excluded subject", async () => {
    const provider = scripted([
      profileReply(input.subjects, { extraKeyword: "photography and politics" }),
      profileReply(input.subjects)
    ]);

    const profile = await createProfileAgent(provider).run(input);

    expect(provider.prompts[1]).toContain("mentions the excluded subject politics");
    const all = profile.subjects.flatMap((subject) => [...subject.keywords, ...subject.subtopics]);
    expect(all.some((value) => value.toLowerCase().includes("politics"))).toBe(false);
  });

  it("gives up with a StructuredOutputError when the reply stays unusable", async () => {
    const provider = scripted([profileReply(input.subjects, { extraKeyword: "politics today" })]);
    await expect(createProfileAgent(provider).run(input)).rejects.toMatchObject({
      name: "StructuredOutputError"
    });
    expect(() =>
      checkProfile(
        JSON.parse(profileReply(input.subjects, { extraKeyword: "politics now" })),
        input
      )
    ).toThrow(/excluded/);
  });

  it("asks for the blog's language, with the excluded subjects and the published titles", () => {
    const prompt = buildProfilePrompt({
      ...input,
      language: "it",
      published: ["Sviluppare una pellicola in casa"]
    });
    expect(prompt).toContain("Italian (it)");
    expect(prompt).toContain("- politics");
    expect(prompt).toContain("Sviluppare una pellicola in casa");
  });
});

describe("profile service (ADR-060)", () => {
  let dir: string;
  let handle: SQLiteMemoryServiceHandle;
  let now: number;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-profile-"));
    handle = await createSQLiteMemoryService({ filePath: path.join(dir, "memory.db") });
    now = Date.parse("2026-12-01T10:00:00Z");
  });

  afterEach(async () => {
    await handle.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const service = (env: Record<string, string>, llm: ReturnType<typeof scripted>) =>
    createProfileService({
      config: loadEnv({ OPENBLOG_LOG_LEVEL: "fatal", ...env }),
      store: handle.profiles,
      backlog: handle.backlog,
      usage: handle.scheduler,
      state: handle.serverState,
      llm: llm as never,
      logger,
      clock: () => new Date(now)
    });

  it("builds nothing without subjects", async () => {
    const llm = scripted([profileReply(["x"])]);
    const profiles = service({}, llm);
    expect(await profiles.ensure()).toBeNull();
    expect(profiles.view().state).toBe("no_subjects");
    expect(llm.prompts).toHaveLength(0);
  });

  it("builds once, rebuilds when the subjects change, refreshes after a month", async () => {
    const llm = scripted([profileReply(["Bread", "Coffee"]), profileReply(["Bread", "Tea"])]);
    const env = { OPENBLOG_SUBJECTS: "Bread\nCoffee" };

    const first = await service(env, llm).ensure();
    expect(first).toMatchObject({ version: 1, reason: "created" });
    expect(await service(env, llm).ensure()).toMatchObject({ version: 1 });
    expect(llm.prompts).toHaveLength(1);
    // Its cost counts toward the monthly cap.
    expect(handle.scheduler.usageSince(new Date(0)).costUsd).toBeCloseTo(0.001, 6);

    const changed = { OPENBLOG_SUBJECTS: "Bread\nTea" };
    expect(service(changed, llm).view().state).toBe("settings_changed");
    const second = await service(changed, llm).ensure();
    expect(second).toMatchObject({ version: 2, reason: "settings_changed" });
    expect(second!.profile.subjects.map((subject) => subject.name)).toEqual(["Bread", "Tea"]);

    now += PROFILE_REFRESH_DAYS * DAY;
    expect(service(changed, llm).view().state).toBe("expired");
    expect(await service(changed, llm).ensure()).toMatchObject({ version: 3, reason: "refresh" });
    expect(handle.profiles.history().map((record) => record.version)).toEqual([3, 2, 1]);
  });

  it("works in Italian", async () => {
    const llm = scripted([profileReply(["Fotografia analogica"], { language: "it" })]);
    const record = await service(
      { OPENBLOG_SUBJECTS: "Fotografia analogica", OPENBLOG_CONTENT_LANGUAGE: "it" },
      llm
    ).ensure();
    expect(llm.prompts[0]).toContain("Italian (it)");
    expect(record!.profile.subjects[0]!.keywords[0]).toBe("come iniziare Fotografia analogica");
  });

  it("keeps an expired profile when the refresh fails, and waits before trying again", async () => {
    const env = { OPENBLOG_SUBJECTS: "Bread" };
    await service(env, scripted([profileReply(["Bread"])])).ensure();
    now += PROFILE_REFRESH_DAYS * DAY;

    const down = scripted([new Error("provider down")]);
    expect(await service(env, down).ensure()).toMatchObject({ version: 1 });
    expect(service(env, down).view().lastFailure).toMatchObject({ error: "provider down" });
    expect(await service(env, down).ensure()).toMatchObject({ version: 1 });
    expect(down.prompts).toHaveLength(1);

    // New subjects after a failure: no usable profile until one is built.
    const changed = { OPENBLOG_SUBJECTS: "Cheese" };
    expect(service(changed, down).view().lastFailure).toBeNull();
    expect(await service(changed, down).ensure()).toBeNull();
  });
});
