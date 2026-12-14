import type { StatsPayload } from "../api.js";
import { errorBox, errorMessage, type ViewContext } from "../context.js";
import { h, replaceChildren } from "../dom.js";
import { STATS } from "../text.js";

const MIN_ARTICLES = 5;

function weightList(entries: Record<string, { weight: number; articles: number }>): HTMLElement {
  const sorted = Object.entries(entries).sort((a, b) => b[1].weight - a[1].weight);
  return h(
    "ul",
    {},
    sorted.map(([name, entry]) =>
      h(
        "li",
        { "data-weight": name },
        h("strong", {}, name),
        " ",
        h(
          "span",
          { class: `badge ${entry.weight > 1 ? "ok" : entry.weight < 1 ? "warn" : ""}` },
          STATS.weight(entry.weight, entry.articles)
        )
      )
    )
  );
}

function draw(root: HTMLElement, stats: StatsPayload): void {
  const enabled = stats.tracker.enabled || stats.searchConsole.enabled;
  const fetch = stats.searchConsole.lastFetch;
  replaceChildren(
    root,
    h("h1", {}, STATS.title),
    h("p", { class: "muted" }, STATS.intro),
    h(
      "p",
      {},
      h(
        "span",
        { class: `badge ${stats.tracker.enabled ? "ok" : ""}` },
        STATS.tracker(stats.tracker.enabled)
      ),
      " ",
      h(
        "span",
        { class: `badge ${stats.searchConsole.enabled ? "ok" : ""}` },
        STATS.searchConsole(stats.searchConsole.enabled)
      ),
      fetch && !fetch.error
        ? [
            " ",
            h(
              "span",
              { class: "muted" },
              STATS.lastRead(new Date(fetch.at).toLocaleString(), fetch.rows)
            )
          ]
        : null
    ),
    fetch?.error
      ? h("div", { class: "notice bad", role: "alert" }, STATS.readFailed(fetch.error))
      : null,
    enabled ? null : h("div", { class: "notice warn" }, STATS.off),
    h(
      "section",
      { class: "card", "data-section": "learned" },
      h("h2", {}, STATS.learned),
      stats.weights
        ? h(
            "div",
            { class: "profile-grid" },
            h("div", {}, h("h4", {}, STATS.subjects), weightList(stats.weights.subjects)),
            h("div", {}, h("h4", {}, STATS.types), weightList(stats.weights.types))
          )
        : h("p", { class: "muted" }, STATS.notEnough(MIN_ARTICLES))
    ),
    h(
      "section",
      { class: "card", "data-section": "articles" },
      h("h2", {}, STATS.articles(stats.periodDays)),
      stats.articles.length > 0
        ? h(
            "div",
            { class: "table-wrap" },
            h(
              "table",
              {},
              h(
                "thead",
                {},
                h(
                  "tr",
                  {},
                  STATS.columns.map((column) => h("th", { scope: "col" }, column))
                )
              ),
              h(
                "tbody",
                {},
                stats.articles.map((article) =>
                  h(
                    "tr",
                    { "data-article": article.workflowId },
                    h(
                      "td",
                      {},
                      h(
                        "a",
                        { href: `#/runs/${encodeURIComponent(article.workflowId)}` },
                        article.title ?? article.workflowId
                      )
                    ),
                    h("td", {}, article.subject ?? "—"),
                    h("td", {}, article.articleType ?? "—"),
                    h("td", { class: "num" }, String(article.views)),
                    h("td", { class: "num" }, String(article.clicks)),
                    h("td", { class: "num" }, String(article.impressions)),
                    h("td", { class: "num" }, article.rate.toFixed(1))
                  )
                )
              )
            )
          )
        : h("p", { class: "muted" }, STATS.noArticles)
    ),
    stats.searchConsole.enabled
      ? h(
          "section",
          { class: "card", "data-section": "opportunities" },
          h("h2", {}, STATS.opportunities),
          h("p", { class: "muted" }, STATS.opportunitiesIntro),
          stats.opportunities.length > 0
            ? h(
                "ul",
                {},
                stats.opportunities.map((entry) =>
                  h(
                    "li",
                    {},
                    h("strong", {}, entry.query),
                    " — ",
                    h(
                      "span",
                      { class: "muted" },
                      STATS.opportunity(entry.impressions, entry.position)
                    )
                  )
                )
              )
            : h("p", { class: "muted" }, STATS.noOpportunities)
        )
      : null
  );
}

/** The performance of the articles and what selection learned from it, read-only (ADR-068). */
export function renderStats(root: HTMLElement, context: ViewContext): void {
  replaceChildren(root, h("p", { class: "muted" }, "Loading…"));
  context.api
    .stats()
    .then((stats) => draw(root, stats))
    .catch((error: unknown) => replaceChildren(root, errorBox(errorMessage(error))));
}
