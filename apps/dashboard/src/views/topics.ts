import {
  ApiError,
  type Candidate,
  type CandidateStatus,
  type CollectReport,
  type SchedulerStatus
} from "../api.js";
import { errorBox, errorMessage, withBusy, type ViewContext } from "../context.js";
import { field, formValues, h, replaceChildren, showFieldErrors } from "../dom.js";
import {
  briefToFormValues,
  candidateSources,
  filterCandidates,
  formatCost,
  formatRelative,
  parseBriefFields,
  statusLabel,
  topicActions,
  type BriefFormValues,
  type TopicFilter
} from "../state.js";
import { briefFields, fillForm, textInput } from "./brief-form.js";

const STATUSES: CandidateStatus[] = ["new", "accepted", "dropped", "used"];

const TOPIC_TONE: Record<CandidateStatus, string> = {
  new: "busy",
  accepted: "ok",
  dropped: "muted",
  used: "muted"
};

const topicBadge = (status: CandidateStatus): HTMLElement =>
  h("span", { class: `badge ${TOPIC_TONE[status]}`, "data-topic-status": status }, status);

function schedulerCard(status: SchedulerStatus): HTMLElement {
  const last = status.recentRuns[0];
  const { limits, last24h } = status;
  const usage = (used: string, limit: string | null) =>
    limit === null ? used : `${used} of ${limit}`;
  return h(
    "section",
    { class: "card scheduler", "aria-label": "Scheduler" },
    h("h2", {}, "Scheduler"),
    h(
      "dl",
      { class: "facts" },
      h("dt", {}, "Last run-once"),
      h(
        "dd",
        {},
        last
          ? [
              h("strong", {}, statusLabel(last.status)),
              ` ${formatRelative(last.finishedAt)}`,
              last.workflowId
                ? [
                    " · ",
                    h("a", { href: `#/runs/${encodeURIComponent(last.workflowId)}` }, "run"),
                    last.runStatus ? ` (${statusLabel(last.runStatus)})` : null
                  ]
                : null,
              last.detail ? h("div", { class: "muted" }, last.detail) : null
            ]
          : "never (schedule run-once has not been called yet)"
      ),
      h("dt", {}, "Runs, last 24 h"),
      h(
        "dd",
        {},
        usage(
          String(last24h.runs),
          limits.maxRunsPerDay === null ? null : String(limits.maxRunsPerDay)
        )
      ),
      h("dt", {}, "Cost, last 24 h"),
      h(
        "dd",
        {},
        usage(
          formatCost(last24h.costUsd) === "–" ? "$0" : formatCost(last24h.costUsd),
          limits.maxCostPerDay === null ? null : `$${limits.maxCostPerDay}`
        )
      ),
      h("dt", {}, "Window"),
      h(
        "dd",
        {},
        limits.allowedWindow
          ? `${limits.allowedWindow} (${limits.insideWindow ? "inside now" : "outside now"})`
          : "any time"
      ),
      h("dt", {}, "Accepted, waiting"),
      h("dd", {}, String(status.acceptedWaiting))
    ),
    status.blockedBy
      ? h("div", { class: "notice warn" }, `A call now would stop: ${status.blockedBy.detail}`)
      : null
  );
}

function collectNotice(report: CollectReport): HTMLElement {
  const failed = report.sources.filter((source) => source.status === "failed");
  const { counts } = report;
  return h(
    "div",
    { class: `notice ${failed.length > 0 ? "warn" : "ok"}`, role: "status" },
    h(
      "strong",
      {},
      `Collected: ${counts.created} new, ${counts.refreshed} refreshed, ${counts.unchanged} unchanged, ${counts.skipped} already covered`
    ),
    failed.length > 0
      ? h(
          "ul",
          {},
          failed.map((source) =>
            h(
              "li",
              {},
              `${source.name}: ${source.error?.message ?? "failed"}`,
              h("small", { class: "muted" }, ` (${source.error?.code ?? "error"})`)
            )
          )
        )
      : null
  );
}

/** The inline form of accept or generate: the brief fields, prefilled. */
function briefForm(options: {
  action: "accept" | "generate";
  candidate: Candidate;
  submitLabel: string;
  onSubmit: (
    values: BriefFormValues & { useEnrichment?: boolean },
    button: HTMLButtonElement
  ) => void;
  onCancel: () => void;
}): HTMLFormElement {
  const submit = h("button", { type: "submit", class: "primary" }, options.submitLabel);
  const cancel = h("button", { type: "button", class: "ghost" }, "Cancel");
  cancel.addEventListener("click", options.onCancel);
  const { candidate } = options;
  const form = h(
    "form",
    { class: "inline-form", "data-form": options.action, novalidate: true },
    h(
      "p",
      { class: "muted" },
      options.action === "accept"
        ? "Brief stored with the candidate and used by its run (blank: the configured defaults)."
        : "Brief of this run: the stored one, edited here. The candidate's page grounds the article unless sources are listed."
    ),
    briefFields(),
    options.action === "accept" && candidate.enrichment
      ? h(
          "label",
          { class: "check" },
          h("input", { type: "checkbox", name: "useEnrichment" }),
          ` Use the proposal: keyword "${candidate.enrichment.targetKeyword}" and its angle (fields above win)`
        )
      : null,
    options.action === "generate"
      ? h(
          "label",
          { class: "check" },
          h("input", { type: "checkbox", name: "force" }),
          " Generate even if the topic was already published"
        )
      : null,
    h("div", { class: "actions" }, cancel, submit)
  );
  fillForm(form, briefToFormValues(candidate.brief));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const values = formValues(form) as BriefFormValues & { useEnrichment?: boolean };
    const parsed = parseBriefFields(values);
    showFieldErrors(form, parsed.ok ? {} : parsed.errors);
    if (parsed.ok) options.onSubmit(values, submit);
  });
  return form;
}

function candidateCard(
  candidate: Candidate,
  context: ViewContext,
  reload: () => Promise<void>
): HTMLElement {
  const allowed = topicActions(candidate);
  const panel = h("div", { class: "panel" });
  const card = h("article", { class: "card candidate", "data-candidate": candidate.id });
  const closePanel = () => replaceChildren(panel);

  const button = (label: string, action: string, tone = "") =>
    h("button", { type: "button", class: `small ${tone}`, "data-action": action }, label);

  const acceptButton = button(
    candidate.status === "accepted" ? "Edit brief" : "Accept",
    "accept",
    candidate.status === "accepted" ? "" : "primary"
  );
  const generateButton = button("Generate now", "generate");
  const enrichButton = button(candidate.enrichment ? "Propose again" : "Propose angle", "enrich");
  const dropButton = button("Drop", "drop", "danger");

  acceptButton.addEventListener("click", () =>
    replaceChildren(
      panel,
      briefForm({
        action: "accept",
        candidate,
        submitLabel: candidate.status === "accepted" ? "Save brief" : "Accept",
        onCancel: closePanel,
        onSubmit: (values, submit) =>
          void withBusy(context, submit, async () => {
            const parsed = parseBriefFields(values);
            if (!parsed.ok) return;
            await context.api.acceptTopic(
              candidate.id,
              parsed.brief,
              Boolean(values.useEnrichment)
            );
            context.toast(`Accepted: ${candidate.title}`);
            await reload();
          })
      })
    )
  );

  generateButton.addEventListener("click", () =>
    replaceChildren(
      panel,
      briefForm({
        action: "generate",
        candidate,
        submitLabel: "Start run",
        onCancel: closePanel,
        onSubmit: (values, submit) =>
          void withBusy(context, submit, async () => {
            const parsed = parseBriefFields(values);
            if (!parsed.ok) return;
            const started = await context.api.generateTopic(
              candidate.id,
              parsed.brief,
              Boolean(values.force)
            );
            context.toast("Run started");
            context.navigate(`#/runs/${encodeURIComponent(started.workflowId)}`);
          })
      })
    )
  );

  enrichButton.addEventListener(
    "click",
    () =>
      void withBusy(context, enrichButton, async () => {
        enrichButton.textContent = "Asking the model…";
        await context.api.enrichTopic(candidate.id);
        context.toast("Proposal stored");
        await reload();
      })
  );

  dropButton.addEventListener("click", () => {
    const reason = textInput("reason", { maxlength: "500", placeholder: "Optional" });
    const confirm = h("button", { type: "submit", class: "danger" }, "Drop");
    const cancel = h("button", { type: "button", class: "ghost" }, "Cancel");
    cancel.addEventListener("click", closePanel);
    const form = h(
      "form",
      { class: "inline-form", "data-form": "drop" },
      field("Reason", reason),
      h("div", { class: "actions" }, cancel, confirm)
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void withBusy(context, confirm, async () => {
        await context.api.dropTopic(candidate.id, reason.value.trim() || undefined);
        context.toast(`Dropped: ${candidate.title}`);
        await reload();
      });
    });
    replaceChildren(panel, form);
    reason.focus();
  });

  const breakdown = Object.entries(candidate.breakdown)
    .filter(([, points]) => points !== 0)
    .map(([factor, points]) => `${factor} ${points > 0 ? "+" : ""}${Math.round(points)}`)
    .join(" · ");

  const briefSummary = candidate.brief
    ? Object.entries(candidate.brief)
        .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(", ") : String(value)}`)
        .join(" · ")
    : null;

  replaceChildren(
    card,
    h(
      "header",
      { class: "candidate-head" },
      h("span", { class: "score", title: "Score, 0 to 100" }, String(candidate.score)),
      h(
        "div",
        {},
        h(
          "h3",
          {},
          h(
            "a",
            { href: candidate.url, rel: "noopener noreferrer", target: "_blank" },
            candidate.title
          )
        ),
        h(
          "div",
          { class: "meta" },
          topicBadge(candidate.status),
          ` ${candidate.source} · `,
          candidate.publishedAt ? `published ${formatRelative(candidate.publishedAt)} · ` : null,
          `collected ${formatRelative(candidate.collectedAt)}`
        )
      )
    ),
    candidate.summary ? h("p", { class: "summary" }, candidate.summary) : null,
    h(
      "p",
      { class: "motivation" },
      candidate.motivation,
      breakdown ? h("small", { class: "muted" }, ` (${breakdown})`) : null
    ),
    candidate.enrichment
      ? h(
          "div",
          { class: "notice" },
          h("strong", {}, `Proposed: ${candidate.enrichment.workingTitle}`),
          h("p", {}, candidate.enrichment.angle),
          h(
            "p",
            { class: "muted" },
            `Keyword "${candidate.enrichment.targetKeyword}". ${candidate.enrichment.motivation}`
          )
        )
      : null,
    candidate.subject ? h("p", { class: "muted" }, `Subject: ${candidate.subject}`) : null,
    briefSummary ? h("p", { class: "muted brief-line" }, `Brief: ${briefSummary}`) : null,
    candidate.decidedBy
      ? h(
          "p",
          { class: "muted" },
          `${statusLabel(candidate.status)} by ${candidate.decidedBy}`,
          candidate.decidedAt ? ` ${formatRelative(candidate.decidedAt)}` : null,
          candidate.decisionNote ? `: ${candidate.decisionNote}` : null
        )
      : null,
    candidate.workflowId
      ? h(
          "p",
          {},
          h("a", { href: `#/runs/${encodeURIComponent(candidate.workflowId)}` }, "Open the run")
        )
      : null,
    h(
      "div",
      { class: "actions start" },
      allowed.accept ? acceptButton : null,
      allowed.generate ? generateButton : null,
      allowed.enrich ? enrichButton : null,
      allowed.drop ? dropButton : null
    ),
    panel
  );
  return card;
}

export function renderTopics(root: HTMLElement, context: ViewContext): void {
  const filter: TopicFilter = { status: "new" };
  let candidates: Candidate[] = [];

  const scheduler = h("div");
  const report = h("div");
  const list = h(
    "div",
    { class: "candidates" },
    h("p", { class: "muted" }, "Loading the backlog…")
  );
  const count = h("p", { class: "muted", "aria-live": "polite" });

  const statusSelect = h(
    "select",
    { name: "status" },
    h("option", { value: "" }, "All statuses"),
    STATUSES.map((status) =>
      h("option", { value: status, selected: status === filter.status }, status)
    )
  );
  const sourceSelect = h("select", { name: "source" }, h("option", { value: "" }, "All sources"));
  const minScore = textInput("minScore", { inputmode: "numeric", placeholder: "0" });
  const collect = h(
    "button",
    { type: "button", class: "primary", "data-action": "collect" },
    "Collect now"
  );

  const renderList = (): void => {
    const shown = filterCandidates(candidates, filter);
    count.textContent = `${shown.length} of ${candidates.length} candidates`;
    if (shown.length === 0) {
      replaceChildren(
        list,
        h(
          "div",
          { class: "empty" },
          h(
            "p",
            {},
            candidates.length === 0 ? "The backlog is empty." : "No candidate matches the filter."
          ),
          candidates.length === 0
            ? h(
                "p",
                { class: "muted" },
                "Collect reads the feeds and sitemaps of OPENBLOG_RESEARCH_SOURCES_FILE."
              )
            : null
        )
      );
      return;
    }
    replaceChildren(
      list,
      shown.map((candidate) => candidateCard(candidate, context, load))
    );
  };

  async function load(): Promise<void> {
    try {
      const [all, status] = await Promise.all([
        context.api.listTopics(undefined, 500),
        context.api.scheduleStatus().catch(() => null)
      ]);
      candidates = all;
      const current = sourceSelect.value;
      replaceChildren(
        sourceSelect,
        h("option", { value: "" }, "All sources"),
        candidateSources(all).map((source) =>
          h("option", { value: source, selected: source === current }, source)
        )
      );
      replaceChildren(scheduler, status ? schedulerCard(status) : null);
      renderList();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        context.unauthorized();
        return;
      }
      replaceChildren(list, errorBox(errorMessage(error)));
    }
  }

  statusSelect.addEventListener("change", () => {
    filter.status = (statusSelect.value || undefined) as CandidateStatus | undefined;
    renderList();
  });
  sourceSelect.addEventListener("change", () => {
    filter.source = sourceSelect.value || undefined;
    renderList();
  });
  minScore.addEventListener("input", () => {
    const value = Number(minScore.value);
    filter.minScore = minScore.value.trim() && Number.isFinite(value) ? value : undefined;
    renderList();
  });
  collect.addEventListener(
    "click",
    () =>
      void withBusy(context, collect, async () => {
        collect.textContent = "Collecting…";
        const result = await context.api.collectTopics();
        replaceChildren(report, collectNotice(result));
        await load();
      })
  );

  replaceChildren(
    root,
    h(
      "header",
      { class: "view-head" },
      h("h1", {}, "Topics"),
      h("div", { class: "actions" }, collect)
    ),
    scheduler,
    report,
    h(
      "div",
      { class: "filters", role: "group", "aria-label": "Filters" },
      field("Status", statusSelect),
      field("Source", sourceSelect),
      field("Min score", minScore)
    ),
    count,
    list
  );
  void load();
}
