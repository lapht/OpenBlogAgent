import type { CalendarEntryPayload, CalendarPayload } from "../api.js";
import { errorBox, errorMessage, type ViewContext } from "../context.js";
import { h, replaceChildren } from "../dom.js";
import { CALENDAR } from "../text.js";

const when = (iso: string, timeZone: string): string => {
  try {
    return new Date(iso).toLocaleString(undefined, {
      timeZone,
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return new Date(iso).toLocaleString();
  }
};

/** An article's title, linked to its run, with its news mark and status. */
function article(entry: CalendarEntryPayload): HTMLElement {
  return h(
    "span",
    {},
    h(
      "a",
      { href: `#/runs/${encodeURIComponent(entry.workflowId)}` },
      entry.title ?? entry.workflowId
    ),
    entry.news ? [" ", h("span", { class: "badge" }, CALENDAR.news)] : null,
    " ",
    h(
      "span",
      { class: `badge ${entry.status === "reverted" ? "bad" : "ok"}` },
      CALENDAR.status[entry.status] ?? entry.status
    ),
    entry.link
      ? [" ", h("a", { href: entry.link, rel: "noopener noreferrer", target: "_blank" }, "↗")]
      : null
  );
}

function draw(root: HTMLElement, calendar: CalendarPayload): void {
  const zone = calendar.timezone;
  replaceChildren(
    root,
    h("h1", {}, CALENDAR.title),
    h("p", { class: "muted" }, CALENDAR.intro),
    calendar.active
      ? [
          h(
            "p",
            {},
            h(
              "span",
              {
                class: `badge ${calendar.buffer.ready >= calendar.buffer.size ? "ok" : "warn"}`,
                "data-buffer": String(calendar.buffer.ready)
              },
              CALENDAR.buffer(calendar.buffer.ready, calendar.buffer.size)
            ),
            " ",
            h("span", { class: "muted" }, CALENDAR.timezone(zone))
          ),
          h(
            "section",
            { class: "card", "data-section": "slots" },
            h("h2", {}, CALENDAR.slots),
            h(
              "ul",
              {},
              calendar.slots.map((slot) =>
                h(
                  "li",
                  { "data-slot": slot.at },
                  h("strong", {}, when(slot.at, zone)),
                  " — ",
                  slot.entry ? article(slot.entry) : h("span", { class: "muted" }, CALENDAR.free)
                )
              )
            )
          )
        ]
      : h("div", { class: "notice warn" }, CALENDAR.off),
    h(
      "section",
      { class: "card", "data-section": "ready" },
      h("h2", {}, CALENDAR.ready),
      calendar.ready.length > 0
        ? h(
            "ul",
            {},
            calendar.ready.map((entry) => h("li", {}, article(entry)))
          )
        : h("p", { class: "muted" }, CALENDAR.noReady)
    ),
    h(
      "section",
      { class: "card", "data-section": "recent" },
      h("h2", {}, CALENDAR.recent),
      calendar.recent.length > 0
        ? h(
            "ul",
            {},
            calendar.recent.map((entry) =>
              h(
                "li",
                {},
                entry.slotAt ? [h("strong", {}, when(entry.slotAt, zone)), " — "] : null,
                article(entry)
              )
            )
          )
        : h("p", { class: "muted" }, CALENDAR.noRecent)
    )
  );
}

/** The publishing calendar, read-only (ADR-067). */
export function renderCalendar(root: HTMLElement, context: ViewContext): void {
  replaceChildren(root, h("p", { class: "muted" }, "Loading…"));
  context.api
    .calendar()
    .then((calendar) => draw(root, calendar))
    .catch((error: unknown) => replaceChildren(root, errorBox(errorMessage(error))));
}
