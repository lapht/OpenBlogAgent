// Tiny DOM helpers. Text always goes in as text nodes; the only HTML string the dashboard sets is
// the escaped output of renderMarkdown.

type Child = Node | string | number | null | undefined | false;
/** A child, or nested lists of them (flattened). */
export type Children = Child | Children[];
type Attributes = Record<string, string | number | boolean | undefined | null | EventListener>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Attributes = {},
  ...children: Children[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith("on") && typeof value === "function") {
      element.addEventListener(name.slice(2).toLowerCase(), value);
    } else if (value === true) {
      element.setAttribute(name, "");
    } else {
      element.setAttribute(name, String(value));
    }
  }
  append(element, children);
  return element;
}

export function append(parent: Node, children: Children[]): void {
  for (const child of (children as unknown[]).flat(Infinity) as Child[]) {
    if (child === null || child === undefined || child === false) continue;
    parent.appendChild(typeof child === "object" ? child : document.createTextNode(String(child)));
  }
}

export function replaceChildren(parent: Element, ...children: Children[]): void {
  parent.replaceChildren();
  append(parent, children);
}

/** A labelled form field; `name` is the key `formValues` reads. */
export function field(
  label: string,
  control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  hint?: string
): HTMLElement {
  const id = control.id || `f-${control.name}`;
  control.id = id;
  return h(
    "div",
    { class: "field" },
    h("label", { for: id }, label),
    control,
    hint ? h("small", { class: "hint" }, hint) : null,
    h("small", { class: "error", "data-error-for": control.name })
  );
}

/** The values of a form's named controls (checkboxes as booleans). */
export function formValues(form: HTMLFormElement): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = {};
  for (const element of Array.from(form.elements)) {
    if (
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement ||
      element instanceof HTMLSelectElement
    ) {
      if (!element.name) continue;
      values[element.name] =
        element instanceof HTMLInputElement && element.type === "checkbox"
          ? element.checked
          : element.value;
    }
  }
  return values;
}

/** Shows one message per field under it, and clears the others. */
export function showFieldErrors(
  form: HTMLFormElement,
  errors: Record<string, string | undefined>
): void {
  for (const slot of Array.from(form.querySelectorAll<HTMLElement>("[data-error-for]"))) {
    const message = errors[slot.dataset.errorFor ?? ""];
    slot.textContent = message ?? "";
    const control = form.elements.namedItem(slot.dataset.errorFor ?? "");
    if (control instanceof HTMLElement) {
      if (message) control.setAttribute("aria-invalid", "true");
      else control.removeAttribute("aria-invalid");
    }
  }
}
