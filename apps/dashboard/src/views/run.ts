import {
  ApiError,
  type CheckedClaim,
  type Cover,
  type RunArticle,
  type RunDetails,
  type RunStep,
  type Verification
} from "../api.js";
import { errorBox, errorMessage, withBusy, type ViewContext } from "../context.js";
import { h, replaceChildren } from "../dom.js";
import { renderMarkdown } from "../markdown.js";
import {
  availableActions,
  formatCost,
  formatDuration,
  formatRelative,
  formatTokens,
  isActive,
  startPoller,
  articleTypeLabel
} from "../state.js";
import { statusBadge } from "./runs.js";

const definition = (pairs: Array<[string, Node | string | null | undefined]>): HTMLElement =>
  h(
    "dl",
    { class: "facts" },
    pairs
      .filter(([, value]) => value !== null && value !== undefined && value !== "")
      .map(([term, value]) => [h("dt", {}, term), h("dd", {}, value)])
      .flat()
  );

function stepRow(step: RunStep): HTMLElement {
  return h(
    "tr",
    { class: step.status === "failed" ? "failed" : undefined },
    h("td", {}, step.step),
    h(
      "td",
      {},
      h("span", { class: `badge ${step.status === "failed" ? "bad" : "ok"}` }, step.status)
    ),
    h("td", { class: "num" }, step.attempt),
    h("td", { class: "model" }, step.model ?? "–"),
    h("td", { class: "num" }, formatTokens(step.usage?.totalTokens)),
    h("td", { class: "num" }, formatCost(step.usage?.costUsd)),
    h("td", { class: "num" }, formatDuration(step.startedAt, step.completedAt)),
    h(
      "td",
      { class: "error-cell" },
      step.errorMessage ? `${step.errorCode ?? "error"}: ${step.errorMessage}` : ""
    )
  );
}

function stepsTable(run: RunDetails): HTMLElement {
  if (run.steps.length === 0) return h("p", { class: "muted" }, "No step has finished yet.");
  return h(
    "div",
    { class: "table-wrap" },
    h(
      "table",
      { class: "steps" },
      h(
        "thead",
        {},
        h(
          "tr",
          {},
          ["Step", "Status", "Attempt", "Model", "Tokens", "Cost", "Time", "Error"].map((label) =>
            h("th", {}, label)
          )
        )
      ),
      h("tbody", {}, run.steps.map(stepRow))
    )
  );
}

function briefFacts(brief: Record<string, unknown> | null): HTMLElement | null {
  if (!brief) return null;
  const show = (value: unknown): string | undefined =>
    value === undefined || value === null
      ? undefined
      : Array.isArray(value)
        ? value.join(", ")
        : String(value);
  return definition([
    [
      "Article type",
      articleTypeLabel(typeof brief.articleType === "string" ? brief.articleType : null) ??
        undefined
    ],
    ["Language", show(brief.language)],
    ["Audience", show(brief.audience)],
    ["Tone", show(brief.tone)],
    ["Target keyword", show(brief.targetKeyword)],
    ["Secondary keywords", show(brief.secondaryKeywords)],
    [
      "Words",
      brief.minWords || brief.maxWords
        ? `${show(brief.minWords) ?? "?"}–${show(brief.maxWords) ?? "?"}`
        : undefined
    ],
    ["Notes", show(brief.notes)],
    ["Sources", show(brief.sources)]
  ]);
}

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

const VERDICT_LABELS: Record<CheckedClaim["verdict"], string> = {
  supported: "Supported",
  unsupported: "Not in the sources",
  contradicted: "Contradicted"
};

function claimRow(claim: CheckedClaim): HTMLElement {
  return h(
    "tr",
    { "data-verdict": claim.verdict },
    h("td", {}, claim.claim),
    h(
      "td",
      {},
      h(
        "span",
        { class: `badge ${claim.verdict === "supported" ? "ok" : "warn"}` },
        VERDICT_LABELS[claim.verdict]
      )
    ),
    h(
      "td",
      {},
      claim.source !== null && claim.url
        ? h(
            "a",
            { href: claim.url, rel: "noopener noreferrer", target: "_blank" },
            `[${claim.source}]`
          )
        : "–"
    ),
    h("td", {}, claim.excerpt ? h("q", {}, claim.excerpt) : "–")
  );
}

const claimTable = (claims: CheckedClaim[]): HTMLElement =>
  h(
    "div",
    { class: "table-wrap" },
    h(
      "table",
      { class: "claims" },
      h(
        "thead",
        {},
        h(
          "tr",
          {},
          h("th", {}, "Claim"),
          h("th", {}, "Verdict"),
          h("th", {}, "Source"),
          h("th", {}, "Excerpt")
        )
      ),
      h("tbody", {}, claims.map(claimRow))
    )
  );

/** The verification report of the run (ADR-064): every claim with its verdict, source and excerpt. */
function verificationSection(report: Verification): HTMLElement {
  const left = report.claims.filter((claim) => claim.verdict !== "supported").length;
  return h(
    "details",
    { class: "verification", open: left > 0 },
    h(
      "summary",
      {},
      `Fact-check: ${plural(report.checked, "claim")} checked against ${plural(report.sources, "source")}, ${report.corrected.length} corrected or removed${left > 0 ? `, ${left} still unsupported` : ""}`
    ),
    h(
      "p",
      { class: "muted" },
      "Checked ",
      h(
        "time",
        { datetime: report.checkedAt, title: report.checkedAt },
        formatRelative(report.checkedAt)
      )
    ),
    report.claims.length > 0
      ? claimTable(report.claims)
      : h("p", { class: "muted" }, "No factual claim found."),
    report.corrected.length > 0
      ? h(
          "div",
          {},
          h("h3", {}, "Corrected or removed before publishing"),
          claimTable(report.corrected)
        )
      : null
  );
}

/** A link to an outside page (an image's page, its author, its license); text when unsafe. */
const outside = (text: string, url: string | null): Node | string =>
  url && /^https?:\/\//i.test(url)
    ? h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, text)
    : text;

/** Where the cover image comes from, its license and its alt text (ADR-066). */
function coverSection(cover: Cover): HTMLElement {
  const summary =
    cover.kind === "generated"
      ? `Cover image: generated (${cover.source}${cover.model ? `, ${cover.model}` : ""})`
      : `Cover image: photo from ${cover.site ?? cover.source}${cover.licenseLabel ? `, ${cover.licenseLabel}` : ""}`;
  return h(
    "details",
    { class: "cover" },
    h("summary", {}, summary),
    definition([
      ["Image", cover.title ? outside(cover.title, cover.pageUrl) : undefined],
      ["Author", cover.creator ? outside(cover.creator, cover.creatorUrl) : undefined],
      ["License", cover.licenseLabel ? outside(cover.licenseLabel, cover.licenseUrl) : undefined],
      ["Alt text", cover.alt],
      ["Searched for", cover.kind === "stock" ? (cover.query ?? undefined) : undefined],
      ["Prompt", cover.prompt ?? undefined],
      ["Relevance", cover.relevance === null ? undefined : cover.relevance.toFixed(2)],
      ["Cost", cover.costUsd > 0 ? formatCost(cover.costUsd) : undefined],
      [
        "Published as",
        cover.stored ? "a copy, uploaded with the post" : "shown from its source's address"
      ]
    ])
  );
}

function articleSection(view: RunArticle, run: RunDetails): HTMLElement {
  const parts: Array<HTMLElement | null> = [];
  const quality = view.quality;
  if (quality) {
    parts.push(
      h(
        "div",
        { class: `notice ${quality.passed ? "ok" : "warn"}` },
        h("strong", {}, quality.passed ? "Quality gate passed" : "Quality gate not passed"),
        quality.violations.length > 0
          ? h(
              "ul",
              { class: "violations" },
              quality.violations.map((violation) =>
                h(
                  "li",
                  {},
                  h("code", {}, violation.code),
                  ` ${violation.message}`,
                  h("small", { class: "muted" }, ` (${violation.severity})`)
                )
              )
            )
          : null
      )
    );
  }
  if (run.review) {
    parts.push(
      h(
        "div",
        { class: "notice" },
        h("strong", {}, `Editorial review: ${run.review.overall.toFixed(1)}`),
        definition(
          Object.entries(run.review.scores).map(([name, score]) => [name, score.toFixed(1)])
        ),
        h("p", {}, run.review.rationale)
      )
    );
  }

  if (view.verification) parts.push(verificationSection(view.verification));
  if (view.cover) parts.push(coverSection(view.cover));

  const article = view.article;
  if (!article) {
    parts.push(h("p", { class: "muted" }, "No article stored yet."));
    return h("section", { class: "card" }, h("h2", {}, "Article"), parts);
  }

  const seo = Object.entries(article.seo).filter(
    ([, value]) => value !== null && value !== undefined && value !== ""
  );
  const body = h("article", { class: "preview" });
  // renderMarkdown escapes the model's text and emits only known markup (see markdown.ts).
  body.innerHTML = renderMarkdown(article.markdown);

  return h(
    "section",
    { class: "card" },
    h("h2", {}, "Article"),
    parts,
    definition([
      ["Title", article.title],
      ["Slug", article.slug],
      ["Category", article.category],
      ["Tags", article.tags.length > 0 ? article.tags.join(", ") : undefined],
      ["Review state", article.reviewState]
    ]),
    seo.length > 0
      ? h(
          "details",
          {},
          h("summary", {}, "SEO metadata"),
          definition(
            seo.map(([key, value]) => [
              key,
              Array.isArray(value)
                ? value.join(", ")
                : typeof value === "object"
                  ? JSON.stringify(value)
                  : String(value)
            ])
          )
        )
      : null,
    body
  );
}

/** A form with one required text area, for reject/revise/override. */
function noteForm(options: {
  label: string;
  name: string;
  submitLabel: string;
  tone?: string;
  required: boolean;
  hint?: string;
  onSubmit: (note: string, button: HTMLButtonElement) => void;
}): HTMLFormElement {
  const area = h("textarea", {
    name: options.name,
    rows: 3,
    required: options.required ? "true" : undefined,
    id: `note-${options.name}`
  });
  const button = h("button", { type: "submit", class: options.tone ?? "" }, options.submitLabel);
  const form = h(
    "form",
    { class: "note-form", "data-action": options.name, novalidate: true },
    h("label", { for: area.id }, options.label),
    area,
    options.hint ? h("small", { class: "hint" }, options.hint) : null,
    h("div", { class: "actions" }, button)
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const note = area.value.trim();
    if (options.required && !note) {
      area.setAttribute("aria-invalid", "true");
      area.focus();
      return;
    }
    area.removeAttribute("aria-invalid");
    options.onSubmit(note, button);
  });
  return form;
}

export function renderRun(root: HTMLElement, context: ViewContext, workflowId: string): void {
  const head = h("header", { class: "view-head" });
  const summary = h("section", { class: "card" });
  const actions = h("section", { class: "card actions-card" });
  const steps = h("section", { class: "card" });
  const article = h("div");
  replaceChildren(root, head, h("p", { class: "muted" }, "Loading run…"));

  let inFlight = false;
  let poller: ReturnType<typeof startPoller> | undefined;

  const after = (message: string) => async (): Promise<void> => {
    context.toast(message);
    await cycle();
  };

  const renderActions = (run: RunDetails, view: RunArticle): void => {
    const allowed = availableActions(run, view, inFlight);
    const id = run.workflowId;
    const blocks: HTMLElement[] = [];

    if (allowed.approve) {
      const approve = async (button: HTMLButtonElement, overrideReason?: string) =>
        withBusy(context, button, async () => {
          button.textContent = "Publishing…";
          const result = await context.api.approve(id, overrideReason);
          await after(`Published: ${result.title}`)();
        });
      if (allowed.approveNeedsOverride) {
        blocks.push(
          noteForm({
            label: "Approve anyway: override reason",
            name: "approve",
            submitLabel: "Approve and publish",
            tone: "primary",
            required: true,
            hint: "The article did not pass the quality gate. The reason is recorded with the approval.",
            onSubmit: (note, button) => void approve(button, note)
          })
        );
      } else {
        const button = h(
          "button",
          { type: "button", class: "primary", "data-action": "approve" },
          "Approve and publish"
        );
        button.addEventListener("click", () => void approve(button));
        blocks.push(
          h(
            "div",
            { class: "note-form" },
            h("span", {}, "Publish the stored article live."),
            h("div", { class: "actions" }, button)
          )
        );
      }
    }
    if (allowed.revise) {
      blocks.push(
        noteForm({
          label: "Revise: feedback for the writer",
          name: "revise",
          submitLabel: "Send back to the writer",
          required: true,
          onSubmit: (note, button) =>
            void withBusy(context, button, async () => {
              await context.api.revise(id, note);
              await after("Revision queued")();
            })
        })
      );
    }
    if (allowed.reject) {
      blocks.push(
        noteForm({
          label: "Reject: reason",
          name: "reject",
          submitLabel: "Reject",
          tone: "danger",
          required: true,
          hint: "Terminal: the run can no longer be approved, revised or resumed.",
          onSubmit: (note, button) =>
            void withBusy(context, button, async () => {
              await context.api.reject(id, note);
              await after("Run rejected")();
            })
        })
      );
    }
    if (allowed.resume) {
      const force = h("input", { type: "checkbox", name: "force" });
      const button = h("button", { type: "button", "data-action": "resume" }, "Resume");
      button.addEventListener(
        "click",
        () =>
          void withBusy(context, button, async () => {
            await context.api.resume(id, force.checked);
            await after("Resume queued")();
          })
      );
      blocks.push(
        h(
          "div",
          { class: "note-form" },
          h("span", {}, "Continue from the last good step."),
          h("label", { class: "check" }, force, " Ignore the duplicate check"),
          h("div", { class: "actions" }, button)
        )
      );
    }

    if (blocks.length === 0) {
      replaceChildren(
        actions,
        h("h2", {}, "Actions"),
        h(
          "p",
          { class: "muted" },
          isActive(run.status) || inFlight
            ? "The run is queued or executing; this page updates by itself."
            : "No action is available for this run."
        )
      );
    } else {
      replaceChildren(actions, h("h2", {}, "Actions"), blocks);
    }
  };

  const load = async (): Promise<boolean> => {
    try {
      const [run, view, queue] = await Promise.all([
        context.api.getRun(workflowId),
        context.api.getRunArticle(workflowId),
        context.api.queue()
      ]);
      inFlight = queue.active.includes(workflowId);
      const busy = inFlight || isActive(run.status);

      replaceChildren(
        head,
        h("a", { href: "#/runs", class: "back" }, "← Runs"),
        h("h1", {}, run.topic),
        h(
          "div",
          { class: "status-line" },
          statusBadge(run.status),
          busy
            ? h(
                "span",
                { class: "muted", "aria-live": "polite" },
                ` ${queue.running} running, ${queue.waiting} waiting`
              )
            : null
        )
      );
      replaceChildren(
        summary,
        h("h2", {}, "Run"),
        definition([
          ["Id", h("code", {}, run.workflowId)],
          [
            "Created",
            h(
              "time",
              { datetime: run.createdAt, title: run.createdAt },
              formatRelative(run.createdAt)
            )
          ],
          [
            "Completed",
            run.completedAt
              ? h(
                  "time",
                  { datetime: run.completedAt, title: run.completedAt },
                  formatRelative(run.completedAt)
                )
              : null
          ],
          [
            "Settings version",
            run.settingsVersion === null ? "none stored" : String(run.settingsVersion)
          ],
          ["Tokens", formatTokens(run.totalTokens)],
          ["Cost", formatCost(run.costUsd)],
          [
            "Error",
            run.errorMessage
              ? `${run.errorCode ?? "error"}${run.failedStep ? ` at ${run.failedStep}` : ""}: ${run.errorMessage}`
              : null
          ]
        ]),
        briefFacts(view.brief),
        run.decisions.length > 0
          ? h(
              "div",
              {},
              h("h3", {}, "Decisions"),
              h(
                "ul",
                { class: "decisions" },
                run.decisions.map((decision) =>
                  h(
                    "li",
                    {},
                    h("strong", {}, decision.action),
                    ` by ${decision.actor}, ${formatRelative(decision.createdAt)}: `,
                    decision.note
                  )
                )
              )
            )
          : null
      );
      replaceChildren(steps, h("h2", {}, "Steps"), stepsTable(run));
      renderActions(run, view);
      replaceChildren(article, articleSection(view, run));
      replaceChildren(root, head, actions, summary, steps, article);
      return busy;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        context.unauthorized();
        return false;
      }
      replaceChildren(
        root,
        h("a", { href: "#/runs", class: "back" }, "← Runs"),
        errorBox(errorMessage(error))
      );
      return !(error instanceof ApiError && error.status === 404);
    }
  };

  const cycle = async (): Promise<void> => {
    poller?.stop();
    if (await load()) poller = context.track(startPoller({ intervalMs: 2500, tick: load }));
  };
  void cycle();
}
