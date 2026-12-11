import type { ProfilePayload, ProfileSubject, TopicSources } from "../api.js";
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

/** The feeds the agent keeps and those it dropped, read-only (ADR-061). */
function sourcesSection(sources: TopicSources): HTMLElement {
  const active = sources.managed.filter((source) => source.status === "active");
  const dropped = sources.managed.filter((source) => source.status === "dropped");
  return h(
    "section",
    { class: "card", "data-section": "sources" },
    h("h2", {}, BLOG.sources),
    h("p", { class: "muted" }, sources.automatic ? BLOG.sourcesIntro : BLOG.sourcesOff),
    sources.automatic && active.length === 0 ? h("p", {}, BLOG.noFeeds) : null,
    active.length > 0
      ? h(
          "ul",
          {},
          active.map((source) =>
            h(
              "li",
              { "data-feed": source.url },
              h(
                "a",
                { href: source.site, rel: "noopener noreferrer", target: "_blank" },
                source.name
              ),
              " — ",
              h("span", { class: "muted" }, BLOG.feed(source.entries, source.subject))
            )
          )
        )
      : null,
    dropped.length > 0
      ? [
          h("h4", {}, BLOG.dropped),
          h(
            "ul",
            {},
            dropped.map((source) =>
              h("li", {}, source.name, " — ", h("span", { class: "muted" }, source.reason ?? ""))
            )
          )
        ]
      : null,
    sources.file ? h("p", { class: "muted" }, BLOG.file(sources.file.path)) : null
  );
}

/** The editorial profile, read-only (ADR-060). */
export function renderBlog(root: HTMLElement, context: ViewContext): void {
  replaceChildren(root, h("p", { class: "muted" }, "Loading…"));

  const draw = (payload: ProfilePayload, sources?: TopicSources): void => {
    const record = payload.profile;
    const regenerate = h("button", { type: "button" }, BLOG.regenerate);
    regenerate.disabled = payload.state === "no_subjects";
    regenerate.addEventListener("click", () => {
      void withBusy(context, regenerate, async () => {
        await context.api.regenerateProfile();
        context.toast(BLOG.rebuilt);
        draw(await context.api.profile(), sources);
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
        : null,
      sources ? sourcesSection(sources) : null
    );
  };

  Promise.all([context.api.profile(), context.api.topicSources().catch(() => undefined)])
    .then(([payload, sources]) => draw(payload, sources))
    .catch((error: unknown) => replaceChildren(root, errorBox(errorMessage(error))));
}
