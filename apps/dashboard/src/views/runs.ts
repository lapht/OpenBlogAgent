import { ApiError, type RunSummary } from "../api.js";
import { errorBox, errorMessage, type ViewContext } from "../context.js";
import { h, replaceChildren } from "../dom.js";
import {
  articleTypeLabel,
  formatCost,
  formatRelative,
  formatTokens,
  isActive,
  startPoller,
  type Poller,
  statusLabel,
  statusTone
} from "../state.js";

export const statusBadge = (status: string): HTMLElement =>
  h("span", { class: `badge ${statusTone(status)}`, "data-status": status }, statusLabel(status));

function runRow(run: RunSummary): HTMLElement {
  const href = `#/runs/${encodeURIComponent(run.workflowId)}`;
  return h(
    "tr",
    { "data-run": run.workflowId },
    h("td", {}, statusBadge(run.status)),
    h(
      "td",
      { class: "topic" },
      h("a", { href }, run.topic),
      run.articleType
        ? h("small", { class: "muted type" }, ` · ${articleTypeLabel(run.articleType)}`)
        : null,
      run.failedStep ? h("small", { class: "muted" }, ` failed at ${run.failedStep}`) : null
    ),
    h("td", { class: "num" }, run.review ? run.review.overall.toFixed(1) : "–"),
    h("td", { class: "num" }, formatTokens(run.totalTokens)),
    h("td", { class: "num" }, formatCost(run.costUsd)),
    h(
      "td",
      { class: "when" },
      h("time", { datetime: run.createdAt, title: run.createdAt }, formatRelative(run.createdAt))
    )
  );
}

export function renderRuns(root: HTMLElement, context: ViewContext): void {
  const body = h("div", { class: "table-wrap" }, h("p", { class: "muted" }, "Loading runs…"));
  const queueLine = h("p", { class: "muted queue", "aria-live": "polite" });
  const refresh = h("button", { type: "button", class: "ghost" }, "Refresh");

  replaceChildren(
    root,
    h(
      "header",
      { class: "view-head" },
      h("h1", {}, "Runs"),
      h(
        "div",
        { class: "actions" },
        refresh,
        h("a", { class: "button primary", href: "#/runs/new" }, "New run")
      )
    ),
    queueLine,
    body
  );

  const load = async (): Promise<boolean> => {
    try {
      const [runs, queue] = await Promise.all([context.api.listRuns(50), context.api.queue()]);
      queueLine.textContent =
        queue.running + queue.waiting > 0
          ? `Queue: ${queue.running} running, ${queue.waiting} waiting (limit ${queue.concurrency} at once)`
          : "";
      if (runs.length === 0) {
        replaceChildren(
          body,
          h(
            "div",
            { class: "empty" },
            h("p", {}, "No runs yet."),
            h("a", { class: "button primary", href: "#/runs/new" }, "Start the first run")
          )
        );
        return false;
      }
      replaceChildren(
        body,
        h(
          "table",
          { class: "runs" },
          h(
            "thead",
            {},
            h(
              "tr",
              {},
              h("th", {}, "Status"),
              h("th", {}, "Topic"),
              h("th", { class: "num" }, "Review"),
              h("th", { class: "num" }, "Tokens"),
              h("th", { class: "num" }, "Cost"),
              h("th", {}, "Created")
            )
          ),
          h("tbody", {}, runs.map(runRow))
        )
      );
      return runs.some((run) => isActive(run.status));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        context.unauthorized();
        return false;
      }
      replaceChildren(body, errorBox(errorMessage(error)));
      return true;
    }
  };

  // Polls while a run is queued or executing; a settled list is loaded once.
  let poller: Poller | undefined;
  const cycle = async (): Promise<void> => {
    poller?.stop();
    if (await load()) poller = context.track(startPoller({ intervalMs: 4000, tick: load }));
  };
  refresh.addEventListener("click", () => void cycle());
  void cycle();
}
