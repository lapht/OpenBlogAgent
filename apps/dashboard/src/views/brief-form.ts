import { field, h } from "../dom.js";
import { ARTICLE_TYPE_OPTIONS, type BriefFormValues } from "../state.js";

export const textInput = (
  name: string,
  attributes: Record<string, string> = {}
): HTMLInputElement => h("input", { name, type: "text", autocomplete: "off", ...attributes });

const textarea = (name: string, rows = 3): HTMLTextAreaElement => h("textarea", { name, rows });

/** The brief fields (everything but the topic), as the new-run and candidate forms share them. */
export function briefFields(): HTMLElement[] {
  return [
    h(
      "div",
      { class: "grid" },
      field("Language", textInput("language", { placeholder: "en", maxlength: "20" })),
      field("Audience", textInput("audience", { maxlength: "300" })),
      field("Tone", textInput("tone", { maxlength: "200" })),
      field("Target keyword", textInput("targetKeyword", { maxlength: "100" })),
      field("Secondary keywords", textInput("secondaryKeywords"), "Comma-separated"),
      field("Min words", textInput("minWords", { inputmode: "numeric" })),
      field("Max words", textInput("maxWords", { inputmode: "numeric" })),
      field(
        "Article type",
        h(
          "select",
          { name: "articleType" },
          h("option", { value: "" }, "Generic article"),
          ARTICLE_TYPE_OPTIONS.map(([value, label]) => h("option", { value }, label))
        ),
        "Sets the structure, the length and extra checks"
      )
    ),
    field("Notes for the writers", textarea("notes")),
    field(
      "Source pages",
      textarea("sources"),
      "Up to 5 http(s) addresses, one per line: the article is grounded in them"
    )
  ];
}

/** Puts values into a form's named controls. */
export function fillForm(form: HTMLFormElement, values: BriefFormValues): void {
  for (const [name, value] of Object.entries(values)) {
    const control = form.elements.namedItem(name);
    if (control instanceof HTMLInputElement && control.type === "checkbox") {
      control.checked = Boolean(value);
    } else if (
      control instanceof HTMLInputElement ||
      control instanceof HTMLTextAreaElement ||
      control instanceof HTMLSelectElement
    ) {
      control.value = String(value ?? "");
    }
  }
}
