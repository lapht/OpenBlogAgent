import {
  ApiError,
  type ConnectionResult,
  type SettingField,
  type SettingsPayload,
  type SettingsVersion
} from "../api.js";
import { errorBox, errorMessage, withBusy, type ViewContext } from "../context.js";
import { h, replaceChildren } from "../dom.js";
import {
  changesBody,
  formatRelative,
  settingsDiff,
  sourceLabel,
  versionChanges,
  type SettingChange
} from "../state.js";

/** Connection tests offered in each group (ADR-053). */
const PROVIDERS = ["openrouter", "openai-compatible", "ollama"];
const PUBLISHERS = ["markdown", "wordpress", "ghost"];

const show = (value: string | null): string => (value === null ? "(default)" : value);

function resultLine(result: ConnectionResult): HTMLElement {
  return h(
    "div",
    {
      class: `notice ${result.ok ? "ok" : "bad"}`,
      role: "status",
      "data-test-result": result.target
    },
    h("strong", {}, result.ok ? `✓ ${result.target}` : `✗ ${result.target}`),
    ` ${result.detail}`,
    result.model ? ` · model ${result.model}` : null,
    ` · ${result.latencyMs} ms`,
    result.code && !result.ok ? h("small", { class: "muted" }, ` (${result.code})`) : null,
    result.samples && result.samples.length > 0
      ? h(
          "ul",
          {},
          result.samples.map((sample) => h("li", {}, sample))
        )
      : null,
    result.sources && result.sources.some((source) => source.status === "failed")
      ? h(
          "ul",
          {},
          result.sources
            .filter((source) => source.status === "failed")
            .map((source) => h("li", {}, `${source.name}: ${source.error ?? "failed"}`))
        )
      : null
  );
}

/** One control per type. Its value is what would be stored; empty means "remove". */
function control(
  field: SettingField,
  onInput: (value: string) => void,
  /** An unsaved edit, kept when the form is drawn again (after a refused save). */
  edited?: string
): HTMLElement {
  const id = `setting-${field.key}`;
  const disabled = field.locked || field.kind === "bootstrap";
  const current = disabled ? (field.value ?? "") : (edited ?? field.stored ?? "");

  if (field.type === "enum" || field.type === "boolean") {
    const options = field.type === "boolean" ? ["true", "false"] : (field.options ?? []);
    const select = h(
      "select",
      { id, name: field.key, disabled },
      h("option", { value: "" }, `Default${field.default ? ` (${field.default})` : ""}`),
      options.map((option) => h("option", { value: option, selected: option === current }, option))
    );
    select.addEventListener("change", () => onInput(select.value));
    return select;
  }

  if (field.type === "list" && field.options) {
    const chosen = new Set(current ? current.split(",").map((item) => item.trim()) : []);
    const boxes = field.options.map((option) => {
      const box = h("input", {
        type: "checkbox",
        value: option,
        checked: chosen.has(option),
        disabled
      });
      return { option, box, label: h("label", { class: "check" }, box, ` ${option}`) };
    });
    const update = () =>
      onInput(
        boxes
          .filter((item) => item.box.checked)
          .map((item) => item.option)
          .join(",")
      );
    for (const item of boxes) item.box.addEventListener("change", update);
    return h(
      "fieldset",
      { class: "choices", id, disabled },
      h(
        "legend",
        { class: "muted" },
        field.default ? `None checked: the default (${field.default})` : "None checked: unset"
      ),
      boxes.map((item) => item.label)
    );
  }

  const input = h("input", {
    id,
    name: field.key,
    type: "text",
    autocomplete: "off",
    spellcheck: "false",
    inputmode: field.type === "number" ? "decimal" : undefined,
    placeholder: field.default ?? (field.value && !field.stored ? field.value : ""),
    disabled
  });
  input.value = current;
  input.addEventListener("input", () => onInput(input.value));
  return input;
}

function credentialRow(
  field: SettingField,
  context: ViewContext,
  reload: () => Promise<void>
): HTMLElement {
  const status = h(
    "span",
    { class: `badge ${field.set ? "ok" : "muted"}`, "data-secret-status": field.key },
    field.set ? (field.locked ? "set by environment" : "set") : "not set"
  );
  const input = h("input", {
    type: "password",
    name: field.key,
    autocomplete: "new-password",
    placeholder: field.set ? "Enter a new value to replace it" : "Enter the value",
    disabled: field.locked
  });
  const save = h(
    "button",
    { type: "button", class: "small primary", disabled: field.locked },
    "Save"
  );
  const clear = h(
    "button",
    { type: "button", class: "small danger", disabled: field.locked || !field.set },
    "Clear"
  );

  save.addEventListener("click", () => {
    const value = input.value;
    if (!value) {
      input.setAttribute("aria-invalid", "true");
      input.focus();
      return;
    }
    void withBusy(context, save, async () => {
      await context.api.setSecret(field.key, value);
      input.value = "";
      context.toast(`${field.key} stored`);
      await reload();
    });
  });
  clear.addEventListener(
    "click",
    () =>
      void withBusy(context, clear, async () => {
        await context.api.clearSecret(field.key);
        context.toast(`${field.key} cleared`);
        await reload();
      })
  );

  return h(
    "div",
    { class: "setting credential", "data-setting": field.key },
    h("div", { class: "setting-head" }, h("code", {}, field.key), " ", status),
    h("p", { class: "muted" }, field.description),
    h("small", { class: "hint" }, "Write-only: the value is never shown again."),
    h("div", { class: "secret-row" }, input, save, clear)
  );
}

function testPanel(group: string, context: ViewContext): HTMLElement | null {
  const results = h("div", { class: "test-results", "aria-live": "polite" });
  const run = (button: HTMLButtonElement, call: () => Promise<ConnectionResult>) =>
    void withBusy(context, button, async () => {
      button.textContent = "Testing…";
      const result = await call();
      results.prepend(resultLine(result));
    });
  const testButton = (label: string, call: () => Promise<ConnectionResult>, name: string) => {
    const button = h("button", { type: "button", class: "small", "data-test": name }, label);
    button.addEventListener("click", () => run(button, call));
    return button;
  };

  let buttons: HTMLElement[] = [];
  if (group === "providers") {
    buttons = PROVIDERS.map((id) =>
      testButton(`Test ${id}`, () => context.api.testProvider(id), id)
    );
  } else if (group === "publishing") {
    buttons = PUBLISHERS.map((id) =>
      testButton(`Test ${id}`, () => context.api.testPublisher(id), id)
    );
  } else if (group === "notifications") {
    buttons = [
      testButton("Send a test message", () => context.api.testNotification(), "notification")
    ];
  } else if (group === "research") {
    const type = h(
      "select",
      { name: "sourceType" },
      h("option", { value: "feed" }, "feed"),
      h("option", { value: "sitemap" }, "sitemap")
    );
    const url = h("input", {
      type: "text",
      name: "sourceUrl",
      placeholder: "https://example.com/feed.xml"
    });
    const one = h(
      "button",
      { type: "button", class: "small", "data-test": "source" },
      "Test this source"
    );
    one.addEventListener("click", () => {
      if (!/^https?:\/\/\S+$/.test(url.value.trim())) {
        url.setAttribute("aria-invalid", "true");
        return;
      }
      url.removeAttribute("aria-invalid");
      run(one, () =>
        context.api.testSource({ type: type.value as "feed" | "sitemap", url: url.value.trim() })
      );
    });
    buttons = [
      h("div", { class: "source-test" }, type, url, one),
      testButton("Test the sources file", () => context.api.testSource(), "sources-file")
    ];
  } else {
    return null;
  }
  return h(
    "div",
    { class: "tests" },
    h("p", { class: "muted" }, "Connection tests use the saved settings and publish nothing."),
    h("div", { class: "actions start" }, buttons),
    results
  );
}

function historyCard(
  history: { active: number | null; versions: SettingsVersion[] },
  context: ViewContext,
  reload: () => Promise<void>
): HTMLElement {
  if (history.versions.length === 0) {
    return h(
      "section",
      { class: "card", id: "history" },
      h("h2", {}, "History"),
      h("p", { class: "muted" }, "Nothing stored yet: the environment and the defaults apply.")
    );
  }
  const rows = history.versions.map((version, index) => {
    const changes = versionChanges(version, history.versions[index + 1]);
    const isActive = version.id === history.active;
    const rollback = h(
      "button",
      { type: "button", class: "small", "data-rollback": version.id },
      "Roll back to this"
    );
    rollback.addEventListener("click", () => {
      if (
        !window.confirm(
          `Store a new version with the settings of version ${version.id}? Credentials are not affected.`
        )
      )
        return;
      void withBusy(context, rollback, async () => {
        await context.api.rollbackSettings(version.id);
        context.toast(`Rolled back to version ${version.id}`);
        await reload();
      });
    });
    return h(
      "li",
      { class: "version", "data-version": version.id },
      h(
        "div",
        { class: "setting-head" },
        h("strong", {}, `Version ${version.id}`),
        isActive ? h("span", { class: "badge ok" }, "active") : null,
        h("span", { class: "muted" }, ` ${formatRelative(version.createdAt)} by ${version.author}`),
        version.note ? h("span", {}, ` · ${version.note}`) : null
      ),
      changes.length > 0
        ? h(
            "ul",
            { class: "changes" },
            changes.map((change) =>
              h("li", {}, h("code", {}, change.key), ` ${show(change.from)} → ${show(change.to)}`)
            )
          )
        : h(
            "p",
            { class: "muted" },
            "No runtime setting changed (a credential, or the same values)."
          ),
      isActive ? null : h("div", { class: "actions start" }, rollback)
    );
  });
  return h(
    "section",
    { class: "card", id: "history" },
    h("h2", {}, "History"),
    h("ol", { class: "versions" }, rows)
  );
}

export function renderSettings(root: HTMLElement, context: ViewContext): void {
  let payload: SettingsPayload | undefined;
  const edits: Record<string, string> = {};
  const errors: Record<string, string> = {};

  const saveBar = h("div", {
    class: "save-bar",
    hidden: true,
    role: "region",
    "aria-label": "Unsaved changes"
  });
  const body = h("div", {}, h("p", { class: "muted" }, "Loading the settings…"));
  const history = h("div");

  const refreshSaveBar = (): void => {
    if (!payload) return;
    const changes = settingsDiff(payload.fields, edits);
    saveBar.hidden = changes.length === 0;
    if (changes.length === 0) return;
    const review = h(
      "button",
      { type: "button", class: "primary", "data-action": "review" },
      `Review ${changes.length} change${changes.length === 1 ? "" : "s"}`
    );
    const discard = h("button", { type: "button", class: "ghost" }, "Discard");
    discard.addEventListener("click", () => {
      for (const key of Object.keys(edits)) delete edits[key];
      void load();
    });
    review.addEventListener("click", () => openReview(changes));
    replaceChildren(
      saveBar,
      h("span", {}, `${changes.length} unsaved change${changes.length === 1 ? "" : "s"}`),
      h("div", { class: "actions" }, discard, review)
    );
  };

  const openReview = (changes: SettingChange[]): void => {
    const note = h("input", {
      type: "text",
      name: "note",
      maxlength: "500",
      placeholder: "Why (optional, kept in the history)"
    });
    const confirm = h(
      "button",
      { type: "button", class: "primary", "data-action": "save" },
      "Save as a new version"
    );
    const cancel = h("button", { type: "button", class: "ghost" }, "Back");
    cancel.addEventListener("click", refreshSaveBar);
    confirm.addEventListener(
      "click",
      () =>
        void withBusy(context, confirm, async () => {
          try {
            const version = await context.api.updateSettings(
              changesBody(changes),
              note.value.trim() || undefined
            );
            for (const key of Object.keys(edits)) delete edits[key];
            for (const key of Object.keys(errors)) delete errors[key];
            context.toast(`Saved as version ${version.id}; the next run uses it`);
            await load();
          } catch (error) {
            if (error instanceof ApiError && error.code === "invalid_settings") {
              Object.assign(errors, error.fields);
              renderGroups();
              refreshSaveBar();
            }
            throw error;
          }
        })
    );
    replaceChildren(
      saveBar,
      h(
        "div",
        { class: "review" },
        h("strong", {}, "Review the changes"),
        h(
          "table",
          { class: "diff" },
          h(
            "thead",
            {},
            h("tr", {}, h("th", {}, "Setting"), h("th", {}, "Stored now"), h("th", {}, "New"))
          ),
          h(
            "tbody",
            {},
            changes.map((change) =>
              h(
                "tr",
                {},
                h("td", {}, h("code", {}, change.key)),
                h("td", {}, show(change.from)),
                h("td", {}, show(change.to))
              )
            )
          )
        ),
        note,
        h("div", { class: "actions" }, cancel, confirm)
      )
    );
  };

  const fieldRow = (field: SettingField): HTMLElement => {
    if (field.kind === "credential") return credentialRow(field, context, load);
    const error = errors[field.key];
    const input = control(
      field,
      (value) => {
        edits[field.key] = value;
        refreshSaveBar();
      },
      edits[field.key]
    );
    if (error) input.setAttribute("aria-invalid", "true");
    const effective =
      field.kind === "bootstrap" || field.locked
        ? null
        : field.source === "default"
          ? field.default !== undefined
            ? `default: ${field.default}`
            : "unset"
          : null;
    return h(
      "div",
      {
        class: `setting${field.locked || field.kind === "bootstrap" ? " readonly" : ""}`,
        "data-setting": field.key
      },
      h(
        "div",
        { class: "setting-head" },
        h("label", { for: `setting-${field.key}` }, h("code", {}, field.key)),
        " ",
        h(
          "span",
          {
            class: `badge ${field.source === "stored" ? "ok" : field.locked || field.kind === "bootstrap" ? "warn" : "muted"}`
          },
          sourceLabel(field)
        ),
        effective ? h("small", { class: "muted" }, ` ${effective}`) : null
      ),
      h("p", { class: "muted" }, field.description),
      input,
      error ? h("small", { class: "error", role: "alert" }, error) : null,
      field.kind === "bootstrap"
        ? h("small", { class: "hint" }, "Environment only; a restart applies a change.")
        : null
    );
  };

  function renderGroups(): void {
    if (!payload) return;
    const sections = payload.groups.map((group) => {
      const fields = payload!.fields.filter((field) => field.group === group.id);
      return h(
        "section",
        { class: "card settings-group", id: `group-${group.id}`, "data-group": group.id },
        h("h2", {}, group.label),
        testPanel(group.id, context),
        fields.map(fieldRow)
      );
    });
    replaceChildren(
      body,
      h(
        "nav",
        { class: "group-nav", "aria-label": "Settings groups" },
        payload.groups.map((group) =>
          h("a", { href: `#/settings`, "data-jump": group.id }, group.label)
        ),
        h("a", { href: "#/settings", "data-jump": "history" }, "History")
      ),
      sections
    );
    for (const link of Array.from(body.querySelectorAll<HTMLAnchorElement>("[data-jump]"))) {
      link.addEventListener("click", (event) => {
        event.preventDefault();
        const target =
          link.dataset.jump === "history"
            ? document.getElementById("history")
            : document.getElementById(`group-${link.dataset.jump}`);
        target?.scrollIntoView({ block: "start" });
      });
    }
  }

  async function load(): Promise<void> {
    try {
      const [settings, versions] = await Promise.all([
        context.api.getSettings(),
        context.api.settingsHistory(30)
      ]);
      payload = settings;
      replaceChildren(
        head,
        h("h1", {}, "Settings"),
        h(
          "span",
          { class: "muted" },
          settings.version === null
            ? "Nothing stored: environment and defaults"
            : `Active version ${settings.version}`
        )
      );
      renderGroups();
      replaceChildren(history, historyCard(versions, context, load));
      refreshSaveBar();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        context.unauthorized();
        return;
      }
      replaceChildren(body, errorBox(errorMessage(error)));
    }
  }

  const head = h("header", { class: "view-head" }, h("h1", {}, "Settings"));
  replaceChildren(
    root,
    head,
    h(
      "p",
      { class: "muted" },
      "Runtime settings are stored as versions: the next run uses the active one, runs in progress keep theirs. A setting set by an environment variable wins and cannot be changed here."
    ),
    body,
    history,
    saveBar
  );
  void load();
}
