import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { slotsBetween, weeklySlots } from "../../packages/app/src/calendar";
import { loadEnv } from "../../packages/config/src";
import { logger } from "../../packages/logger/src";
import {
  futurePublishAt,
  GhostPublisher,
  MarkdownPublisher,
  WordPressPublisher,
  type PublishArticle
} from "../../packages/publishers/src";
import { GHOST_ADMIN_KEY, GHOST_SITE, stubGhost } from "../mocks/fake-ghost";

const config = (extra: Record<string, string>) =>
  loadEnv({ OPENBLOG_LOG_LEVEL: "fatal", ...extra });

describe("calendar slots (ADR-067)", () => {
  it("uses the publishing days at the publishing time", () => {
    expect(
      weeklySlots({
        OPENBLOG_PUBLISH_DAYS: ["fri", "mon", "wed"],
        OPENBLOG_PUBLISH_TIME: "10:30",
        OPENBLOG_POSTS_PER_WEEK: undefined
      })
    ).toEqual([
      { day: 0, minutes: 630 },
      { day: 2, minutes: 630 },
      { day: 4, minutes: 630 }
    ]);
  });

  it("spreads the articles per week over the week, at 09:00 by default", () => {
    expect(
      weeklySlots({
        OPENBLOG_POSTS_PER_WEEK: 3,
        OPENBLOG_PUBLISH_DAYS: undefined,
        OPENBLOG_PUBLISH_TIME: undefined
      }).map((slot) => slot.day)
    ).toEqual([0, 2, 4]);
    expect(
      weeklySlots({
        OPENBLOG_POSTS_PER_WEEK: 1,
        OPENBLOG_PUBLISH_DAYS: undefined,
        OPENBLOG_PUBLISH_TIME: undefined
      })
    ).toEqual([{ day: 0, minutes: 540 }]);
  });

  it("gives a day more slots, three hours apart, when the week has more articles than days", () => {
    expect(
      weeklySlots({
        OPENBLOG_POSTS_PER_WEEK: 5,
        OPENBLOG_PUBLISH_DAYS: ["mon", "thu"],
        OPENBLOG_PUBLISH_TIME: "08:00"
      })
    ).toEqual([
      { day: 0, minutes: 480 },
      { day: 0, minutes: 660 },
      { day: 0, minutes: 840 },
      { day: 3, minutes: 480 },
      { day: 3, minutes: 660 }
    ]);
  });

  it("keeps only the first days when the week has fewer articles than days", () => {
    expect(
      weeklySlots({
        OPENBLOG_POSTS_PER_WEEK: 2,
        OPENBLOG_PUBLISH_DAYS: ["mon", "wed", "fri"],
        OPENBLOG_PUBLISH_TIME: "09:00"
      }).map((slot) => slot.day)
    ).toEqual([0, 2]);
  });

  it("places the slots in the schedule's time zone, across a DST change", () => {
    const rome = config({
      OPENBLOG_PUBLISH_DAYS: "sat,mon",
      OPENBLOG_PUBLISH_TIME: "09:00",
      OPENBLOG_TIMEZONE: "Europe/Rome"
    });
    // Summer time ends in Rome on Sunday 25 October 2026.
    const slots = slotsBetween(
      rome,
      new Date("2026-10-23T00:00:00Z"),
      new Date("2026-10-27T00:00:00Z")
    );
    expect(slots.map((slot) => slot.toISOString())).toEqual([
      "2026-10-24T07:00:00.000Z",
      "2026-10-26T08:00:00.000Z"
    ]);

    const tokyo = config({
      OPENBLOG_PUBLISH_DAYS: "tue",
      OPENBLOG_PUBLISH_TIME: "06:00",
      OPENBLOG_TIMEZONE: "Asia/Tokyo"
    });
    // 06:00 on Tuesday in Tokyo is Monday 21:00 UTC.
    expect(
      slotsBetween(tokyo, new Date("2026-12-07T00:00:00Z"), new Date("2026-12-14T00:00:00Z")).map(
        (slot) => slot.toISOString()
      )
    ).toEqual(["2026-12-07T21:00:00.000Z"]);
  });
});

const article: PublishArticle = {
  title: "Hello",
  slug: "hello",
  summary: "Summary",
  content: "Body",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  tags: ["a"],
  category: "News",
  author: "OpenBlogAgent",
  language: "en",
  status: "publish"
};

describe("native scheduling of the publishers (ADR-067)", () => {
  afterEach(() => vi.unstubAllGlobals());

  const later = new Date(Date.now() + 2 * 86_400_000);

  it("only schedules a post to publish with a valid time", () => {
    const at = later.toISOString();
    expect(futurePublishAt({ status: "publish", publishAt: at, schedule: true })).toEqual(later);
    expect(futurePublishAt({ status: "publish", publishAt: at })).toBe(undefined);
    expect(futurePublishAt({ status: "publish", publishAt: "soon", schedule: true })).toBe(
      undefined
    );
    expect(futurePublishAt({ status: "draft", publishAt: at, schedule: true })).toBe(undefined);
  });

  it("sends WordPress a future post with its date in UTC", async () => {
    const writes: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if ((init?.method ?? "GET") === "GET")
          return { ok: true, status: 200, json: async () => [] };
        writes.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
        return {
          ok: true,
          status: 201,
          json: async () => ({
            id: 5,
            link: "https://example.com/?p=5",
            status: "future",
            slug: "hello"
          })
        };
      })
    );
    const publisher = new WordPressPublisher(
      { endpoint: "https://example.com/wp-json/wp/v2", username: "u", applicationPassword: "p" },
      logger,
      { list: async () => [], resolve: async () => ({ id: 7, name: "News" }) },
      { list: async () => [], resolveMany: async () => [] }
    );
    expect(publisher.schedules).toBe(true);

    const result = await publisher.publish({
      ...article,
      publishAt: later.toISOString(),
      schedule: true
    });

    expect(result).toMatchObject({ success: true, metadata: { status: "future" } });
    expect(writes[0]).toMatchObject({
      status: "future",
      date_gmt: later.toISOString().slice(0, 19)
    });

    await publisher.publish(article);
    expect(writes[1]!.status).toBe("publish");
    expect(writes[1]).not.toHaveProperty("date_gmt");
  });

  it("sends Ghost a scheduled post with its publication time", async () => {
    const ghost = stubGhost();
    const publisher = new GhostPublisher({ endpoint: GHOST_SITE, apiKey: GHOST_ADMIN_KEY }, logger);
    expect(publisher.schedules).toBe(true);

    await publisher.publish({ ...article, publishAt: later.toISOString(), schedule: true });

    const sent = ghost.requests.find((request) => request.method === "POST")!.body!.posts[0]!;
    expect(sent).toMatchObject({ status: "scheduled", published_at: later.toISOString() });
  });

  it("dates a Markdown file with its slot and cannot schedule", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openblog-calendar-md-"));
    try {
      const publisher = new MarkdownPublisher({ outputDir: dir }, logger);
      expect(publisher.schedules).toBeUndefined();
      const result = await publisher.publish({
        ...article,
        publishAt: "2026-12-09T08:00:00.000Z"
      });
      const text = fs.readFileSync(result.outputPath!, "utf8");
      expect(text).toMatch(/^date: 2026-12-09T08:00:00.000Z$/m);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
