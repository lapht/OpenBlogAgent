import { generateKeyPairSync } from "node:crypto";

import { describe, expect, it } from "vitest";

import { finishArticle } from "../../packages/agents/src";
import {
  chooseArticleType,
  createSearchConsoleClient,
  groupWeights,
  pageKey,
  parseServiceAccount,
  pickBest
} from "../../packages/app/src";
import type { CandidateRecord } from "../../packages/storage/src";

const key = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();
const ACCOUNT = JSON.stringify({ client_email: "a@p.iam.gserviceaccount.com", private_key: key });

describe("performance weights (ADR-068)", () => {
  it("compares each group with the average, pulled to 1 when it has few articles", () => {
    const weights = groupWeights([
      { key: "Bread", rate: 1 },
      { key: "Bread", rate: 1 },
      { key: "Bread", rate: 1 },
      { key: "Coffee", rate: 5 },
      { key: "Coffee", rate: 5 },
      { key: "Coffee", rate: 5 },
      { key: null, rate: 3 }
    ]);
    // Coffee is read 5/3 of the average: with 3 articles half of that gap counts.
    expect(weights.Coffee).toEqual({ weight: 1.33, articles: 3 });
    expect(weights.Bread).toEqual({ weight: 0.67, articles: 3 });
    expect(weights).not.toHaveProperty("null");
  });

  it("stays between 0.5 and 2 and at 1 without any visit", () => {
    const many = (key: string, rate: number) => Array.from({ length: 50 }, () => ({ key, rate }));
    const weights = groupWeights([...many("Hit", 100), ...many("Miss", 0)]);
    expect(weights.Hit!.weight).toBe(1.94);
    expect(weights.Miss!.weight).toBe(0.5);
    expect(groupWeights([{ key: "A", rate: 0 }]).A!.weight).toBe(1);
  });

  it("matches pages whatever the scheme, www. and trailing slash", () => {
    expect(pageKey("https://www.Blog.example.com/post/")).toBe(
      pageKey("http://blog.example.com/post")
    );
    expect(pageKey("not a url")).toBeNull();
  });
});

describe("selection with statistics (ADR-068)", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const candidate = (id: string, subject: string) =>
    ({ id, title: id, subject, score: 50, publishedAt: null }) as unknown as CandidateRecord;
  const judgment = { relevance: 8, timeliness: 5, value: 6, risk: 1, reason: "ok" };
  const judged = [
    { candidate: candidate("bread", "Bread"), judgment: { ...judgment, value: 7 } },
    { candidate: candidate("coffee", "Coffee"), judgment }
  ];

  it("moves the pick to the subject that performs better", () => {
    expect(pickBest(judged, now, () => 0).chosen?.candidate.id).toBe("bread");
    const weights: Record<string, number> = { Bread: 0.8, Coffee: 1.5 };
    expect(
      pickBest(
        judged,
        now,
        () => 0,
        (subject) => weights[subject ?? ""] ?? 1
      ).chosen?.candidate.id
    ).toBe("coffee");
  });

  it("orders the suggested types by how they do, keeping news first for news", () => {
    const weight = (type: string) => ({ list: 1.6, guide: 0.7 })[type] ?? 1;
    expect(chooseArticleType(["guide", "list"], false, []).type).toBe("guide");
    expect(chooseArticleType(["guide", "list"], false, [], weight).type).toBe("list");
    expect(chooseArticleType(["guide", "news"], true, [], weight).type).toBe("news");
  });
});

describe("the tracker's pixel in the article (ADR-068)", () => {
  it("ends the finished article with an empty-alt image, removed by a revision", () => {
    const finished = finishArticle("Body.", {
      language: "en",
      aiNote: false,
      pixel: "https://stats.example.com/t/abc.gif"
    });
    expect(finished.endsWith("![](https://stats.example.com/t/abc.gif)")).toBe(true);
    expect(finishArticle(finished, { language: "en", aiNote: false })).toBe("Body.");
  });
});

describe("Search Console client (ADR-068)", () => {
  it("refuses a JSON that is not a service account key", () => {
    expect(() => parseServiceAccount("{")).toThrow(/not JSON/);
    expect(() => parseServiceAccount('{"type":"authorized_user"}')).toThrow(
      /not a service account key/
    );
    expect(parseServiceAccount(ACCOUNT).client_email).toBe("a@p.iam.gserviceaccount.com");
  });

  it("says which address to add when the property refuses the account", async () => {
    const client = createSearchConsoleClient({
      site: "https://blog.example.com/",
      credentials: ACCOUNT,
      http: async (url) =>
        url.endsWith("/token")
          ? new Response(JSON.stringify({ access_token: "t" }))
          : new Response(
              JSON.stringify({ error: { message: "User does not have sufficient permission" } }),
              {
                status: 403
              }
            )
    });
    await expect(client.check()).rejects.toMatchObject({
      name: "SearchConsoleError",
      code: "forbidden",
      message: expect.stringContaining("add a@p.iam.gserviceaccount.com as a user")
    });
  });

  it("reads every page of rows", async () => {
    const asked: number[] = [];
    const client = createSearchConsoleClient({
      site: "sc-domain:blog.example.com",
      credentials: ACCOUNT,
      http: async (url, init) => {
        if (url.endsWith("/token")) return new Response(JSON.stringify({ access_token: "t" }));
        const { startRow } = JSON.parse(String(init!.body)) as { startRow: number };
        asked.push(startRow);
        const count = startRow === 0 ? 25_000 : 3;
        return new Response(
          JSON.stringify({
            rows: Array.from({ length: count }, (_, index) => ({
              keys: ["2026-12-01", "https://blog.example.com/p/", `q${startRow + index}`],
              clicks: 1,
              impressions: 2,
              position: 3
            }))
          })
        );
      }
    });
    const rows = await client.query("2026-12-01", "2026-12-02");
    expect(asked).toEqual([0, 25_000]);
    expect(rows).toHaveLength(25_003);
  });
});
