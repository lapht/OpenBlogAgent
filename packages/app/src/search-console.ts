import { createSign } from "node:crypto";

import type { SearchStatRow } from "@openblog/storage";

/** Read-only scope of the Search Console API. */
export const SEARCH_CONSOLE_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API_BASE = "https://searchconsole.googleapis.com/webmasters/v3/sites";
/** Rows asked per request (the API's maximum is 25,000). */
const PAGE_SIZE = 25_000;
/** At most this many pages per fetch. */
const MAX_PAGES = 4;

export type SearchConsoleHttp = (url: string, init?: RequestInit) => Promise<Response>;

/** Thrown with a reason a person can act on; `code` tells what failed. */
export class SearchConsoleError extends Error {
  constructor(
    readonly code: "invalid_credentials" | "auth_failed" | "forbidden" | "request_failed",
    message: string
  ) {
    super(message);
    this.name = "SearchConsoleError";
  }
}

interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

/** The service account JSON key, checked; throws `invalid_credentials` with the reason. */
export function parseServiceAccount(json: string): ServiceAccount {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new SearchConsoleError("invalid_credentials", "The service account key is not JSON");
  }
  const account = parsed as Partial<ServiceAccount> & { type?: string };
  if (
    typeof account.client_email !== "string" ||
    typeof account.private_key !== "string" ||
    !account.private_key.includes("PRIVATE KEY")
  ) {
    throw new SearchConsoleError(
      "invalid_credentials",
      "The JSON is not a service account key (client_email and private_key are missing)"
    );
  }
  return account as ServiceAccount;
}

const base64url = (value: Buffer | string): string =>
  Buffer.from(value).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

/** The signed assertion a service account exchanges for an access token (RS256, one hour). */
export function serviceAccountAssertion(account: ServiceAccount, now: Date): string {
  const iat = Math.floor(now.getTime() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({
      iss: account.client_email,
      scope: SEARCH_CONSOLE_SCOPE,
      aud: account.token_uri ?? TOKEN_URL,
      iat,
      exp: iat + 3600
    })
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  return `${header}.${claims}.${base64url(signer.sign(account.private_key))}`;
}

export interface SearchConsoleClient {
  /** Rows per day, page and query between two days (YYYY-MM-DD, inclusive). */
  query(startDate: string, endDate: string): Promise<SearchStatRow[]>;
  /** Checks the key and the access to the property, reading one row. */
  check(): Promise<{ detail: string }>;
}

export function createSearchConsoleClient(options: {
  site: string;
  credentials: string;
  http?: SearchConsoleHttp;
  clock?: () => Date;
}): SearchConsoleClient {
  const http = options.http ?? ((url, init) => fetch(url, init));
  const clock = options.clock ?? (() => new Date());
  const account = parseServiceAccount(options.credentials);

  async function token(): Promise<string> {
    const response = await http(account.token_uri ?? TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: serviceAccountAssertion(account, clock())
      }).toString(),
      signal: AbortSignal.timeout(20_000)
    });
    const body = (await response.json().catch(() => ({}))) as {
      access_token?: string;
      error_description?: string;
      error?: string;
    };
    if (!response.ok || !body.access_token) {
      throw new SearchConsoleError(
        "auth_failed",
        `Google refused the service account key: ${body.error_description ?? body.error ?? response.status}`
      );
    }
    return body.access_token;
  }

  async function page(
    accessToken: string,
    startDate: string,
    endDate: string,
    startRow: number,
    rowLimit: number
  ): Promise<SearchStatRow[]> {
    const response = await http(
      `${API_BASE}/${encodeURIComponent(options.site)}/searchAnalytics/query`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          startDate,
          endDate,
          dimensions: ["date", "page", "query"],
          rowLimit,
          startRow
        }),
        signal: AbortSignal.timeout(30_000)
      }
    );
    const body = (await response.json().catch(() => ({}))) as {
      rows?: Array<{ keys?: string[]; clicks?: number; impressions?: number; position?: number }>;
      error?: { message?: string };
    };
    if (response.status === 401 || response.status === 403) {
      throw new SearchConsoleError(
        "forbidden",
        `The service account cannot read ${options.site}: add ${account.client_email} as a user of the property (${body.error?.message ?? response.status})`
      );
    }
    if (!response.ok) {
      throw new SearchConsoleError(
        "request_failed",
        `Search Console answered ${response.status}: ${body.error?.message ?? "no detail"}`
      );
    }
    return (body.rows ?? []).flatMap((row) => {
      const [day, pageUrl, query] = row.keys ?? [];
      if (!day || !pageUrl || query === undefined) return [];
      return [
        {
          day,
          page: pageUrl,
          query,
          clicks: Math.round(row.clicks ?? 0),
          impressions: Math.round(row.impressions ?? 0),
          position: row.position ?? 0
        }
      ];
    });
  }

  return {
    async query(startDate, endDate) {
      const accessToken = await token();
      const rows: SearchStatRow[] = [];
      for (let index = 0; index < MAX_PAGES; index += 1) {
        const batch = await page(accessToken, startDate, endDate, index * PAGE_SIZE, PAGE_SIZE);
        rows.push(...batch);
        if (batch.length < PAGE_SIZE) break;
      }
      return rows;
    },

    async check() {
      const accessToken = await token();
      const day = new Date(clock().getTime() - 7 * 86_400_000).toISOString().slice(0, 10);
      await page(accessToken, day, day, 0, 1);
      return { detail: `${account.client_email} can read ${options.site}` };
    }
  };
}
