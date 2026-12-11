import type { ProfilePayload, ProfileSubject } from "../api.js";
import { errorBox, errorMessage, withBusy, type ViewContext } from "../context.js";
import { h, replaceChildren } from "../dom.js";
import { BLOG } from "../text.js";

const list = (title: string, items: string[]): HTMLElement =>
  h(
    "div",
    {},
    h("h4", {}, title),
    h(
      "ul",
      {},
      items.map((item) => h("li", {}, item))
    )
  );

function subjectCard(subject: ProfileSubject): HTMLElement {
  return h(
    "section",
    { class: "card" },
    h("h3", {}, subject.name),
    h(
      "div",
      { class: "profile-grid" },
      list(BLOG.subtopics, subject.subtopics),
      list(BLOG.keywords, subject.keywords),
      list(BLOG.questions, subject.questions),
      list(BLOG.angles, subject.angles)
    )
  );
}

/** The editorial profile, read-only (ADR-060). */
export function renderBlog(root: HTMLElement, context: ViewContext): void {
  replaceChildren(root, h("p", { class: "muted" }, "Loading…"));

  const draw = (payload: ProfilePayload): void => {
    const record = payload.profile;
    const regenerate = h("button", { type: "button" }, BLOG.regenerate);
    regenerate.disabled = payload.state === "no_subjects";
    regenerate.addEventListener("click", () => {
      void withBusy(context, regenerate, async () => {
        await context.api.regenerateProfile();
        context.toast(BLOG.rebuilt);
        draw(await context.api.profile());
      });
    });
    replaceChildren(
      root,
      h("h1", {}, BLOG.title),
      h("p", { class: "muted" }, BLOG.intro),
      h(
        "div",
        { class: "status-head" },
        h(
          "p",
          {},
          h(
            "span",
            { class: `badge ${payload.state === "current" ? "ok" : "warn"}` },
            BLOG.state[payload.state] ?? payload.state
          )
        ),
        regenerate
      ),
      payload.lastFailure
        ? h("div", { class: "notice bad", role: "alert" }, BLOG.failed(payload.lastFailure.error))
        : null,
      record
        ? [
            h(
              "p",
              { class: "muted" },
              BLOG.built(new Date(record.createdAt).toLocaleString(), record.version)
            ),
            h(
              "dl",
              {},
              h("dt", {}, BLOG.audience),
              h("dd", {}, record.profile.audience),
              h("dt", {}, BLOG.tone),
              h("dd", {}, record.profile.tone),
              payload.excluded.length > 0
                ? [h("dt", {}, BLOG.excluded), h("dd", {}, payload.excluded.join(", "))]
                : null
            ),
            record.profile.styleHints.length > 0
              ? list(BLOG.style, record.profile.styleHints)
              : null,
            record.profile.subjects.map(subjectCard)
          ]
        : null
    );
  };

  context.api
    .profile()
    .then(draw)
    .catch((error: unknown) => replaceChildren(root, errorBox(errorMessage(error))));
}
