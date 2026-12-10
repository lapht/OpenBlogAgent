import { withBusy, type ViewContext } from "../context.js";
import { field, formValues, h, replaceChildren, showFieldErrors } from "../dom.js";
import { parseBriefForm, type BriefFormValues } from "../state.js";
import { briefFields, fillForm, textInput as input } from "./brief-form.js";

export function renderNewRun(
  root: HTMLElement,
  context: ViewContext,
  preset: BriefFormValues = {}
): void {
  const submit = h("button", { type: "submit", class: "primary" }, "Start run");
  const form = h(
    "form",
    { class: "card form", novalidate: true },
    field(
      "Topic",
      input("topic", { required: "true", maxlength: "500" }),
      "What the article is about"
    ),
    h(
      "details",
      { class: "brief" },
      h("summary", {}, "Brief (optional: blank fields use the configured defaults)"),
      briefFields()
    ),
    h(
      "label",
      { class: "check" },
      h("input", { type: "checkbox", name: "force" }),
      " Generate even if the topic, slug or title was already published"
    ),
    h(
      "div",
      { class: "actions" },
      h("a", { href: "#/runs", class: "button ghost" }, "Cancel"),
      submit
    )
  );

  fillForm(form, preset);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const parsed = parseBriefForm(formValues(form) as BriefFormValues);
    if (!parsed.ok) {
      showFieldErrors(form, parsed.errors);
      const details = form.querySelector("details");
      if (details && Object.keys(parsed.errors).some((key) => key !== "topic")) details.open = true;
      return;
    }
    showFieldErrors(form, {});
    void withBusy(context, submit, async () => {
      submit.textContent = "Starting…";
      const started = await context.api.startRun(parsed.body);
      context.toast("Run started");
      context.navigate(`#/runs/${encodeURIComponent(started.workflowId)}`);
    });
  });

  replaceChildren(root, h("header", { class: "view-head" }, h("h1", {}, "New run")), form);
  (form.elements.namedItem("topic") as HTMLInputElement).focus();
}
