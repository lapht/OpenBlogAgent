import { withBusy, type ViewContext } from "../context.js";
import { field, formValues, h, replaceChildren, showFieldErrors } from "../dom.js";
import { parseBriefForm, type BriefFormValues } from "../state.js";

const input = (name: string, attributes: Record<string, string> = {}): HTMLInputElement =>
  h("input", { name, type: "text", autocomplete: "off", ...attributes });
const textarea = (name: string, rows = 3): HTMLTextAreaElement => h("textarea", { name, rows });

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
      h(
        "div",
        { class: "grid" },
        field("Language", input("language", { placeholder: "en", maxlength: "20" })),
        field("Audience", input("audience", { maxlength: "300" })),
        field("Tone", input("tone", { maxlength: "200" })),
        field("Target keyword", input("targetKeyword", { maxlength: "100" })),
        field("Secondary keywords", input("secondaryKeywords"), "Comma-separated"),
        field("Min words", input("minWords", { inputmode: "numeric" })),
        field("Max words", input("maxWords", { inputmode: "numeric" }))
      ),
      field("Notes for the writers", textarea("notes")),
      field(
        "Source pages",
        textarea("sources"),
        "Up to 5 http(s) addresses, one per line: the article is grounded in them"
      )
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

  for (const [name, value] of Object.entries(preset)) {
    const control = form.elements.namedItem(name);
    if (control instanceof HTMLInputElement && control.type === "checkbox")
      control.checked = Boolean(value);
    else if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement)
      control.value = String(value);
  }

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
