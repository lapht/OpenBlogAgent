import type { Overview } from "../api.js";
import { errorMessage, withBusy, type ViewContext } from "../context.js";
import { h, replaceChildren } from "../dom.js";
import { startPoller, statusTone } from "../state.js";
import { HOME } from "../text.js";

const usd = (value: number): string => `$${value < 10 ? value.toFixed(2) : value.toFixed(0)}`;

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit"
  });
}

/** The status page (ADR-057): what the autopilot does, what it costs, what needs the owner. */
export function renderHome(root: HTMLElement, context: ViewContext): void {
  replaceChildren(root, h("p", { class: "muted" }, "Loading…"));

  const draw = (overview: Overview): void => {
    const enabled = overview.autopilot.enabled;
    const toggle = h("button", { type: "button" }, enabled ? HOME.pause : HOME.resume);
    toggle.addEventListener("click", () => {
      void withBusy(context, toggle, async () => {
        await context.api.updateSettings(
          { OPENBLOG_SCHEDULER_ENABLED: enabled ? "false" : "true" },
          enabled ? "autopilot paused" : "autopilot resumed"
        );
        draw(await context.api.overview());
      });
    });
    const month = overview.month;
    replaceChildren(
      root,
      h("h1", {}, HOME.title),
      h(
        "section",
        { class: "card status-card" },
        h(
          "div",
          { class: "status-head" },
          h(
            "h2",
            {},
            h("span", { class: `badge ${enabled ? "ok" : "warn"}` }, enabled ? HOME.on : HOME.off)
          ),
          toggle
        ),
        enabled
          ? h(
              "p",
              {},
              overview.rhythm?.nextSlot ? HOME.next(when(overview.rhythm.nextSlot)) : HOME.nextAny
            )
          : null,
        month
          ? h(
              "p",
              {},
              HOME.month(usd(month.costUsd), month.cap === null ? null : usd(month.cap)),
              month.cap
                ? h("progress", {
                    max: String(month.cap),
                    value: String(Math.min(month.costUsd, month.cap)),
                    "aria-label": "Budget used"
                  })
                : null
            )
          : null,
        enabled && overview.autopilot.pause
          ? h(
              "div",
              {
                class: `notice ${overview.autopilot.pause.needsUser ? "bad" : "warn"}`,
                role: "status"
              },
              HOME.selfPaused(overview.autopilot.pause.detail, overview.autopilot.pause.needsUser)
            )
          : enabled && overview.blockedBy
            ? h("p", { class: "muted" }, HOME.waiting(overview.blockedBy.detail))
            : null
      ),
      h(
        "section",
        { class: "card" },
        h("h2", {}, HOME.problems),
        overview.problems.length === 0
          ? h("p", { class: "muted" }, HOME.allGood)
          : h(
              "ul",
              { class: "problems" },
              overview.problems.map((problem) => h("li", {}, problem))
            ),
        overview.setupCompleted ? null : h("p", {}, h("a", { href: "#/setup" }, HOME.wizard))
      ),
      overview.autopilotActivity.length > 0
        ? h(
            "section",
            { class: "card" },
            h("h2", {}, HOME.activity),
            h(
              "ul",
              { class: "activity" },
              overview.autopilotActivity.map((entry) =>
                h("li", {}, h("span", { class: "muted" }, when(entry.at)), " ", entry.detail ?? "")
              )
            )
          )
        : null,
      h(
        "section",
        { class: "card" },
        h("h2", {}, HOME.recent),
        overview.recentRuns.length === 0
          ? h("p", { class: "muted" }, HOME.none)
          : h(
              "ul",
              { class: "recent" },
              overview.recentRuns.map((run) =>
                h(
                  "li",
                  {},
                  h(
                    "span",
                    { class: `badge ${statusTone(run.status)}`, "data-status": run.status },
                    run.status.replace(/_/g, " ")
                  ),
                  " ",
                  h("a", { href: `#/runs/${encodeURIComponent(run.workflowId)}` }, run.topic)
                )
              )
            )
      )
    );
  };

  const load = async (): Promise<boolean> => {
    try {
      draw(await context.api.overview());
    } catch (error) {
      replaceChildren(root, h("p", { class: "error", role: "alert" }, errorMessage(error)));
    }
    return true;
  };
  void load();
  context.track(startPoller({ intervalMs: 30_000, tick: load }));
}
