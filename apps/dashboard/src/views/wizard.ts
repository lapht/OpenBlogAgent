import type { ConnectionResult, Preset, SettingField, TrialResult } from "../api.js";
import { errorMessage, type ViewContext } from "../context.js";
import { field, h, replaceChildren } from "../dom.js";
import { renderMarkdown } from "../markdown.js";
import { AUDIENCES, LANGUAGES, TONES, WEEKDAY_NAMES, WIZARD } from "../text.js";

const STEPS = ["blog", "ai", "publish", "rhythm", "start"] as const;
type Step = (typeof STEPS)[number];
const NOTE = "setup wizard";

/** Days spread over the week for a number of articles per week (Mon..Sun). */
export function spreadDays(perWeek: number): string[] {
  const order = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
  const patterns: Record<number, number[]> = {
    1: [1],
    2: [1, 3],
    3: [0, 2, 4],
    4: [0, 1, 3, 4],
    5: [0, 1, 2, 3, 4],
    6: [0, 1, 2, 3, 4, 5],
    7: [0, 1, 2, 3, 4, 5, 6]
  };
  return (patterns[Math.min(Math.max(perWeek, 1), 7)] ?? [0]).map((index) => order[index]!);
}

/** The WordPress REST base URL (ADR-002) from the address of the blog as a person types it. */
export function wordpressEndpoint(address: string): string {
  const trimmed = address.trim().replace(/\/+$/, "");
  if (/\/wp-json(\/wp\/v2)?$/.test(trimmed)) {
    return trimmed.endsWith("/wp/v2") ? trimmed : `${trimmed}/wp/v2`;
  }
  return `${/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`}/wp-json/wp/v2`;
}

const usd = (value: number): string =>
  value < 0.01
    ? `$${value.toFixed(4)}`
    : value < 10
      ? `$${value.toFixed(2)}`
      : `$${value.toFixed(0)}`;

/**
 * The setup wizard (ADR-057): five steps that write settings and credentials through the same
 * API as the Settings page, each with a test where something external is involved.
 */
export function renderWizard(root: HTMLElement, context: ViewContext, stepName?: string): void {
  const step: Step = (STEPS as readonly string[]).includes(stepName ?? "")
    ? (stepName as Step)
    : "blog";
  replaceChildren(root, h("p", { class: "muted" }, "Loading…"));
  context.api
    .getSettings()
    .then((settings) => {
      const values = new Map(settings.fields.map((item) => [item.key, item]));
      const view = { root, context, values, step };
      const body =
        step === "blog"
          ? blogStep(view)
          : step === "ai"
            ? aiStep(view)
            : step === "publish"
              ? publishStep(view)
              : step === "rhythm"
                ? rhythmStep(view)
                : startStep(view);
      const index = STEPS.indexOf(step);
      replaceChildren(
        root,
        h(
          "section",
          { class: "wizard" },
          h("p", { class: "muted wizard-progress" }, WIZARD.stepOf(index + 1, STEPS.length)),
          h(
            "ol",
            { class: "wizard-steps", "aria-label": WIZARD.title },
            STEPS.map((_name, position) =>
              h(
                "li",
                position === index
                  ? { "aria-current": "step" }
                  : position < index
                    ? { class: "done" }
                    : {},
                [
                  WIZARD.blog.title,
                  WIZARD.ai.title,
                  WIZARD.publish.title,
                  WIZARD.rhythm.title,
                  WIZARD.start.title
                ][position]
              )
            )
          ),
          body,
          index === 0
            ? h(
                "p",
                {},
                h(
                  "button",
                  {
                    type: "button",
                    class: "link",
                    onclick: () =>
                      void context.api
                        .completeSetup()
                        .then(() => context.navigate("#/settings"))
                        .catch((error: unknown) => context.toast(errorMessage(error), "bad"))
                  },
                  WIZARD.skip
                )
              )
            : null
        )
      );
      root.querySelector<HTMLElement>("input, select, textarea")?.focus();
    })
    .catch((error: unknown) => {
      replaceChildren(root, h("p", { class: "error", role: "alert" }, errorMessage(error)));
    });
}

interface StepView {
  root: HTMLElement;
  context: ViewContext;
  values: Map<string, SettingField>;
  step: Step;
}

const current = (view: StepView, key: string): string =>
  view.values.get(key)?.value ?? view.values.get(key)?.default ?? "";

function next(view: StepView): void {
  view.context.navigate(`#/setup/${STEPS[STEPS.indexOf(view.step) + 1]}`);
}

function back(view: StepView): HTMLElement | null {
  const index = STEPS.indexOf(view.step);
  return index > 0
    ? h("a", { class: "button", href: `#/setup/${STEPS[index - 1]}` }, WIZARD.back)
    : null;
}

/** Saves settings (one new version) and credentials, then moves on. */
async function save(
  view: StepView,
  changes: Record<string, string | null>,
  secrets: Record<string, string> = {}
): Promise<void> {
  for (const [name, value] of Object.entries(secrets)) {
    if (value.trim()) await view.context.api.setSecret(name, value.trim());
  }
  const changed = Object.fromEntries(
    Object.entries(changes).filter(
      ([key, value]) => (view.values.get(key)?.stored ?? null) !== value
    )
  );
  if (Object.keys(changed).length > 0) await view.context.api.updateSettings(changed, NOTE);
}

function form(
  view: StepView,
  title: string,
  intro: string,
  fields: Array<HTMLElement | null>,
  submit: (message: HTMLElement) => Promise<void>
): HTMLFormElement {
  const message = h("p", { class: "error", role: "alert" });
  const button = h("button", { type: "submit", class: "primary" }, WIZARD.next);
  const element = h(
    "form",
    { class: "card form", novalidate: "true" },
    h("h1", {}, title),
    h("p", { class: "muted" }, intro),
    fields,
    message,
    h("div", { class: "actions" }, back(view), button)
  );
  element.addEventListener("submit", (event) => {
    event.preventDefault();
    message.textContent = "";
    button.disabled = true;
    submit(message)
      .catch((error: unknown) => {
        message.textContent = errorMessage(error);
      })
      .finally(() => {
        button.disabled = false;
      });
  });
  return element;
}

function select(
  name: string,
  options: Array<[string, string]>,
  selected: string
): HTMLSelectElement {
  return h(
    "select",
    { name },
    options.map(([value, label]) => h("option", { value, selected: value === selected }, label))
  );
}

/** A select of suggestions plus "Other…", which reveals a free text field. */
function choiceWithOther(name: string, options: string[], selected: string): HTMLElement {
  const known = options.includes(selected) || !selected;
  const other = h("input", {
    name: `${name}-other`,
    value: known ? "" : selected,
    maxlength: "200"
  });
  const menu = select(
    name,
    [...options.map((option): [string, string] => [option, option]), ["", "Other…"]],
    known ? selected || options[0]! : ""
  );
  menu.id = `f-${name}`;
  other.setAttribute("aria-label", "Other");
  other.hidden = menu.value !== "";
  menu.addEventListener("change", () => {
    other.hidden = menu.value !== "";
    if (!other.hidden) other.focus();
  });
  return h("div", { class: "choice-other" }, menu, other);
}

function chosen(element: HTMLElement, name: string): string {
  const menu = element.querySelector<HTMLSelectElement>(`select[name=${name}]`)!;
  const other = element.querySelector<HTMLInputElement>(`input[name=${name}-other]`)!;
  return (menu.value || other.value).trim();
}

function blogStep(view: StepView): HTMLElement {
  const text = WIZARD.blog;
  const language = select(
    "language",
    LANGUAGES,
    current(view, "OPENBLOG_CONTENT_LANGUAGE") || "en"
  );
  const subjects = h(
    "textarea",
    { name: "subjects", rows: "4", required: "true" },
    current(view, "OPENBLOG_SUBJECTS")
  );
  const audience = choiceWithOther("audience", AUDIENCES, current(view, "OPENBLOG_AUDIENCE"));
  const tone = choiceWithOther("tone", TONES, current(view, "OPENBLOG_TONE"));
  const excluded = h(
    "textarea",
    { name: "excluded", rows: "2" },
    current(view, "OPENBLOG_EXCLUDED_SUBJECTS")
  );
  const lines = (value: string) =>
    value
      .split(/[\n,]/)
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n");
  return form(
    view,
    text.title,
    text.intro,
    [
      field(text.language, language),
      field(text.subjects, subjects, text.subjectsHint),
      h("div", { class: "field" }, h("label", { for: "f-audience" }, text.audience), audience),
      h("div", { class: "field" }, h("label", { for: "f-tone" }, text.tone), tone),
      field(text.excluded, excluded, text.excludedHint)
    ],
    async (message) => {
      if (!lines(subjects.value)) {
        message.textContent = text.subjectsMissing;
        subjects.focus();
        return;
      }
      await save(view, {
        OPENBLOG_CONTENT_LANGUAGE: language.value,
        OPENBLOG_SUBJECTS: lines(subjects.value),
        OPENBLOG_EXCLUDED_SUBJECTS: lines(excluded.value) || null,
        OPENBLOG_AUDIENCE: chosen(audience, "audience") || null,
        OPENBLOG_TONE: chosen(tone, "tone") || null
      });
      next(view);
    }
  );
}

/** A Test button that reports the result next to it. */
function tester(label: string, run: () => Promise<ConnectionResult>): HTMLElement {
  const output = h("p", { class: "test-result", role: "status" });
  const button = h("button", { type: "button" }, label);
  button.addEventListener("click", () => {
    button.disabled = true;
    output.textContent = "…";
    output.className = "test-result";
    run()
      .then((result) => {
        output.textContent = result.ok
          ? WIZARD.ai.testOk(result.detail)
          : WIZARD.ai.testFailed(result.detail);
        output.classList.add(result.ok ? "ok" : "bad");
      })
      .catch((error: unknown) => {
        output.textContent = WIZARD.ai.testFailed(errorMessage(error));
        output.classList.add("bad");
      })
      .finally(() => {
        button.disabled = false;
      });
  });
  return h("div", { class: "tester" }, button, output);
}

function radios(name: string, options: Array<[string, string]>, selected: string): HTMLElement {
  return h(
    "fieldset",
    { class: "choices" },
    options.map(([value, label]) =>
      h(
        "label",
        { class: "choice" },
        h("input", { type: "radio", name, value, checked: value === selected }),
        h("span", {}, label)
      )
    )
  );
}

const radioValue = (element: HTMLElement, name: string): string =>
  element.querySelector<HTMLInputElement>(`input[name=${name}]:checked`)?.value ?? "";

function aiStep(view: StepView): HTMLElement {
  const text = WIZARD.ai;
  const providers = current(view, "OPENBLOG_PROVIDERS").split(",")[0] || "openrouter";
  const provider = radios(
    "provider",
    [
      ["openrouter", text.openrouter],
      ["openai-compatible", text.openai],
      ["ollama", text.ollama]
    ],
    providers
  );
  const keyHint = (key: string, hint: string) =>
    view.values.get(key)?.set ? `${hint} ${text.keyKept}` : hint;
  const routerKey = h("input", { name: "openrouterKey", type: "password", autocomplete: "off" });
  const presetsBox = h("div", { class: "presets", role: "radiogroup", "aria-label": text.quality });
  const openrouter = h(
    "div",
    { class: "provider-fields", "data-provider": "openrouter" },
    field(text.openrouterKey, routerKey, keyHint("OPENROUTER_API_KEY", text.openrouterHint)),
    h("p", { class: "label" }, text.quality),
    presetsBox
  );
  const compatibleUrl = h("input", {
    name: "compatibleUrl",
    value: current(view, "OPENAI_COMPATIBLE_BASE_URL"),
    placeholder: "https://api.openai.com/v1"
  });
  const compatibleKey = h("input", {
    name: "compatibleKey",
    type: "password",
    autocomplete: "off"
  });
  const compatibleModel = h("input", {
    name: "compatibleModel",
    value: current(view, "OPENAI_COMPATIBLE_MODEL")
  });
  const compatible = h(
    "div",
    { class: "provider-fields", "data-provider": "openai-compatible" },
    field(text.openaiUrl, compatibleUrl),
    field(text.openaiKey, compatibleKey, keyHint("OPENAI_COMPATIBLE_API_KEY", "")),
    field(text.openaiModel, compatibleModel)
  );
  const ollamaUrl = h("input", { name: "ollamaUrl", value: current(view, "OLLAMA_BASE_URL") });
  const ollamaModel = h("input", { name: "ollamaModel", value: current(view, "OLLAMA_MODEL") });
  const ollama = h(
    "div",
    { class: "provider-fields", "data-provider": "ollama" },
    field(text.ollamaUrl, ollamaUrl),
    field(text.ollamaModel, ollamaModel)
  );

  let presets: Preset[] = [];
  const writer = current(view, "OPENBLOG_MODEL_WRITER");
  const perWeek = Number(current(view, "OPENBLOG_POSTS_PER_WEEK")) || 3;
  view.context.api
    .presets(perWeek)
    .then((result) => {
      presets = result.presets.filter((preset) => preset.models);
      const selected =
        presets.find((preset) => preset.models!.OPENBLOG_MODEL_WRITER === writer)?.id ?? "balanced";
      replaceChildren(
        presetsBox,
        presets.map((preset) =>
          h(
            "label",
            { class: "choice preset" },
            h("input", {
              type: "radio",
              name: "preset",
              value: preset.id,
              checked: preset.id === selected
            }),
            h(
              "span",
              {},
              h("strong", {}, preset.label),
              " — ",
              preset.description,
              h(
                "small",
                { class: "muted" },
                preset.costPerArticle === null
                  ? ""
                  : ` ${text.perArticle(usd(preset.costPerArticle))}; ${text.perMonth(usd(preset.costPerMonth ?? 0))}`
              )
            )
          )
        ),
        result.pricesAvailable ? null : h("small", { class: "muted" }, text.noPrices)
      );
    })
    .catch((error: unknown) => {
      replaceChildren(presetsBox, h("p", { class: "error" }, errorMessage(error)));
    });

  const sections = [openrouter, compatible, ollama];
  const show = () => {
    const value = radioValue(provider, "provider");
    for (const section of sections) section.hidden = section.dataset.provider !== value;
  };
  provider.addEventListener("change", show);
  show();

  const apply = async () => {
    const value = radioValue(provider, "provider");
    if (value === "openrouter") {
      const preset = presets.find((item) => item.id === radioValue(presetsBox, "preset"));
      await save(
        view,
        {
          OPENBLOG_PROVIDERS: "openrouter",
          ...(preset?.models ?? {})
        },
        { OPENROUTER_API_KEY: routerKey.value }
      );
    } else if (value === "openai-compatible") {
      await save(
        view,
        {
          OPENBLOG_PROVIDERS: "openai-compatible",
          OPENAI_COMPATIBLE_BASE_URL: compatibleUrl.value.trim() || null,
          OPENAI_COMPATIBLE_MODEL: compatibleModel.value.trim() || null,
          OPENBLOG_MODEL_WRITER: null,
          OPENBLOG_MODEL_EDITOR: null
        },
        { OPENAI_COMPATIBLE_API_KEY: compatibleKey.value }
      );
    } else {
      await save(view, {
        OPENBLOG_PROVIDERS: "ollama",
        OLLAMA_BASE_URL: ollamaUrl.value.trim() || null,
        OLLAMA_MODEL: ollamaModel.value.trim() || null,
        OPENBLOG_MODEL_WRITER: null,
        OPENBLOG_MODEL_EDITOR: null
      });
    }
    return value;
  };

  return form(
    view,
    text.title,
    text.intro,
    [
      h("div", { class: "field" }, h("p", { class: "label" }, text.provider), provider),
      openrouter,
      compatible,
      ollama,
      tester(text.test, async () => view.context.api.testProvider(await apply()))
    ],
    async () => {
      await apply();
      next(view);
    }
  );
}

function guide(steps: readonly string[]): HTMLElement {
  return h(
    "ol",
    { class: "guide" },
    steps.map((line) => h("li", {}, line))
  );
}

function publishStep(view: StepView): HTMLElement {
  const text = WIZARD.publish;
  const selected =
    current(view, "OPENBLOG_DEFAULT_PUBLISHER") ||
    (current(view, "OPENBLOG_WORDPRESS_ENDPOINT") ? "wordpress" : "markdown");
  const target = radios(
    "target",
    [
      ["wordpress", text.wordpress],
      ["ghost", text.ghost],
      ["markdown", text.files]
    ],
    selected
  );
  const wpUrl = h("input", {
    name: "wpUrl",
    value: current(view, "OPENBLOG_WORDPRESS_ENDPOINT").replace(/\/wp-json\/wp\/v2\/?$/, ""),
    placeholder: "https://myblog.com"
  });
  const wpUser = h("input", {
    name: "wpUser",
    value: current(view, "OPENBLOG_WORDPRESS_USERNAME")
  });
  const wpPassword = h("input", { name: "wpPassword", type: "password", autocomplete: "off" });
  const ghostUrl = h("input", {
    name: "ghostUrl",
    value: current(view, "OPENBLOG_GHOST_ENDPOINT"),
    placeholder: "https://myblog.com"
  });
  const ghostKey = h("input", { name: "ghostKey", type: "password", autocomplete: "off" });
  const kept = (key: string) => (view.values.get(key)?.set ? WIZARD.ai.keyKept : undefined);
  const sections = [
    h(
      "div",
      { class: "provider-fields", "data-target": "wordpress" },
      field(text.wordpressUrl, wpUrl),
      field(text.wordpressUser, wpUser),
      guide(text.wordpressGuide),
      field(text.wordpressPassword, wpPassword, kept("OPENBLOG_WORDPRESS_APPLICATION_PASSWORD"))
    ),
    h(
      "div",
      { class: "provider-fields", "data-target": "ghost" },
      field(text.ghostUrl, ghostUrl),
      guide(text.ghostGuide),
      field(text.ghostKey, ghostKey, kept("OPENBLOG_GHOST_ADMIN_API_KEY"))
    ),
    h(
      "div",
      { class: "provider-fields", "data-target": "markdown" },
      h("p", { class: "muted" }, text.filesHint)
    )
  ];
  const show = () => {
    const value = radioValue(target, "target");
    for (const section of sections) section.hidden = section.dataset.target !== value;
  };
  target.addEventListener("change", show);
  show();

  // Cover images (ADR-066): on by default with Openverse; keys and an image model are optional.
  const strategy = select(
    "imageStrategy",
    [
      ["stock-then-ai", text.imagesStockThenAi],
      ["stock", text.imagesStock],
      ["ai", text.imagesAi],
      ["off", text.imagesOff]
    ],
    current(view, "OPENBLOG_IMAGE_STRATEGY") || "stock-then-ai"
  );
  const pexelsKey = h("input", { name: "pexelsKey", type: "password", autocomplete: "off" });
  const unsplashKey = h("input", { name: "unsplashKey", type: "password", autocomplete: "off" });
  const cloudflareAccount = h("input", {
    name: "cloudflareAccount",
    value: current(view, "OPENBLOG_CLOUDFLARE_ACCOUNT_ID")
  });
  const cloudflareToken = h("input", {
    name: "cloudflareToken",
    type: "password",
    autocomplete: "off"
  });
  const images = h(
    "details",
    { class: "images" },
    h("summary", {}, text.imagesTitle),
    h("p", { class: "muted" }, text.imagesIntro),
    field(text.imagesStrategy, strategy),
    guide(text.imagesKeysGuide),
    field(text.pexelsKey, pexelsKey, kept("OPENBLOG_PEXELS_API_KEY")),
    field(text.unsplashKey, unsplashKey, kept("OPENBLOG_UNSPLASH_ACCESS_KEY")),
    guide(text.cloudflareGuide),
    field(text.cloudflareAccount, cloudflareAccount),
    field(text.cloudflareToken, cloudflareToken, kept("OPENBLOG_CLOUDFLARE_API_TOKEN"))
  );
  const applyImages = () =>
    save(
      view,
      {
        // The default stays unset, so a later change of default reaches this blog too.
        OPENBLOG_IMAGE_STRATEGY: strategy.value === "stock-then-ai" ? null : strategy.value,
        OPENBLOG_CLOUDFLARE_ACCOUNT_ID: cloudflareAccount.value.trim() || null
      },
      {
        OPENBLOG_PEXELS_API_KEY: pexelsKey.value,
        OPENBLOG_UNSPLASH_ACCESS_KEY: unsplashKey.value,
        OPENBLOG_CLOUDFLARE_API_TOKEN: cloudflareToken.value
      }
    );

  // Statistics (ADR-068): both parts optional; the key is a credential like the others.
  const trackerUrl = h("input", {
    name: "trackerUrl",
    type: "url",
    value: current(view, "OPENBLOG_STATS_TRACKER_URL"),
    placeholder: "https://stats.myblog.com"
  });
  const consoleSite = h("input", {
    name: "consoleSite",
    value: current(view, "OPENBLOG_SEARCH_CONSOLE_SITE"),
    placeholder: "sc-domain:myblog.com"
  });
  const consoleKey = h("textarea", { name: "consoleKey", rows: "4", autocomplete: "off" });
  const applyStats = () =>
    save(
      view,
      {
        OPENBLOG_STATS_TRACKER_URL: trackerUrl.value.trim().replace(/\/+$/, "") || null,
        OPENBLOG_SEARCH_CONSOLE_SITE: consoleSite.value.trim() || null
      },
      { OPENBLOG_SEARCH_CONSOLE_CREDENTIALS: consoleKey.value.trim() }
    );
  const statistics = h(
    "details",
    { class: "images" },
    h("summary", {}, text.statsTitle),
    h("p", { class: "muted" }, text.statsIntro),
    guide(text.trackerGuide),
    field(text.trackerUrl, trackerUrl),
    guide(text.searchConsoleGuide),
    field(text.searchConsoleSite, consoleSite),
    field(text.searchConsoleKey, consoleKey, kept("OPENBLOG_SEARCH_CONSOLE_CREDENTIALS")),
    tester(text.searchConsoleTest, async () => {
      await applyStats();
      return view.context.api.checkSearchConsole();
    })
  );

  const apply = async () => {
    await applyImages();
    await applyStats();
    const value = radioValue(target, "target");
    if (value === "wordpress") {
      await save(
        view,
        {
          OPENBLOG_DEFAULT_PUBLISHER: "wordpress",
          OPENBLOG_WORDPRESS_ENDPOINT: wpUrl.value.trim() ? wordpressEndpoint(wpUrl.value) : null,
          OPENBLOG_WORDPRESS_USERNAME: wpUser.value.trim() || null
        },
        { OPENBLOG_WORDPRESS_APPLICATION_PASSWORD: wpPassword.value }
      );
    } else if (value === "ghost") {
      await save(
        view,
        {
          OPENBLOG_DEFAULT_PUBLISHER: "ghost",
          OPENBLOG_GHOST_ENDPOINT: ghostUrl.value.trim().replace(/\/+$/, "") || null
        },
        { OPENBLOG_GHOST_ADMIN_API_KEY: ghostKey.value }
      );
    } else {
      await save(view, { OPENBLOG_DEFAULT_PUBLISHER: "markdown" });
    }
    return value;
  };

  return form(
    view,
    text.title,
    text.intro,
    [
      target,
      ...sections,
      tester(text.test, async () => view.context.api.testPublisher(await apply())),
      images,
      statistics
    ],
    async () => {
      await apply();
      next(view);
    }
  );
}

function rhythmStep(view: StepView): HTMLElement {
  const text = WIZARD.rhythm;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const perWeekValue = Number(current(view, "OPENBLOG_POSTS_PER_WEEK")) || 3;
  const perWeek = select(
    "perWeek",
    [1, 2, 3, 4, 5, 6, 7].map((count): [string, string] => [String(count), String(count)]),
    String(perWeekValue)
  );
  const storedDays = current(view, "OPENBLOG_PUBLISH_DAYS");
  const days = h(
    "fieldset",
    { class: "days" },
    h("legend", {}, text.days),
    WEEKDAY_NAMES.map(([code, name]) =>
      h(
        "label",
        {},
        h("input", {
          type: "checkbox",
          name: `day-${code}`,
          value: code,
          checked: (storedDays ? storedDays.split(",") : spreadDays(perWeekValue)).includes(code)
        }),
        name
      )
    )
  );
  perWeek.addEventListener("change", () => {
    const spread = spreadDays(Number(perWeek.value));
    for (const box of Array.from(days.querySelectorAll<HTMLInputElement>("input"))) {
      box.checked = spread.includes(box.value);
    }
    void estimate();
  });
  const time = h("input", {
    name: "time",
    type: "time",
    value: current(view, "OPENBLOG_PUBLISH_TIME") || "09:00"
  });
  const cap = h("input", {
    name: "cap",
    id: "f-cap",
    type: "number",
    min: "1",
    step: "1",
    value: current(view, "OPENBLOG_MAX_COST_PER_MONTH") || "10"
  });
  const capHint = h("small", { class: "hint" }, text.capHint(null));
  const estimate = async () => {
    try {
      const writer = current(view, "OPENBLOG_MODEL_WRITER");
      const { presets } = await view.context.api.presets(Number(perWeek.value));
      const preset = presets.find((item) => item.models?.OPENBLOG_MODEL_WRITER === writer);
      capHint.textContent = text.capHint(
        preset?.costPerMonth === null || preset?.costPerMonth === undefined
          ? null
          : usd(preset.costPerMonth)
      );
    } catch {
      capHint.textContent = text.capHint(null);
    }
  };
  void estimate();
  const policy = radios(
    "policy",
    [
      ["publish_if_gate_passes", text.auto],
      ["draft", text.drafts]
    ],
    current(view, "OPENBLOG_PUBLICATION_POLICY") === "draft" &&
      view.values.get("OPENBLOG_PUBLICATION_POLICY")?.source !== "default"
      ? "draft"
      : "publish_if_gate_passes"
  );

  return form(
    view,
    text.title,
    text.intro,
    [
      field(text.perWeek, perWeek),
      days,
      field(text.time, time, text.timezone(zone)),
      h("div", { class: "field" }, h("label", { for: "f-cap" }, text.cap), cap, capHint),
      h("div", { class: "field" }, h("p", { class: "label" }, text.policy), policy)
    ],
    async (message) => {
      const chosenDays = Array.from(days.querySelectorAll<HTMLInputElement>("input:checked")).map(
        (box) => box.value
      );
      if (chosenDays.length === 0) {
        message.textContent = "Choose at least one day.";
        return;
      }
      await save(view, {
        OPENBLOG_POSTS_PER_WEEK: perWeek.value,
        OPENBLOG_PUBLISH_DAYS: chosenDays.join(","),
        OPENBLOG_PUBLISH_TIME: time.value || "09:00",
        OPENBLOG_TIMEZONE: zone,
        OPENBLOG_MAX_COST_PER_MONTH: cap.value || null,
        OPENBLOG_PUBLICATION_POLICY: radioValue(policy, "policy")
      });
      next(view);
    }
  );
}

function startStep(view: StepView): HTMLElement {
  const text = WIZARD.start;
  const subjects = current(view, "OPENBLOG_SUBJECTS")
    .split(/\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const topic = h("input", {
    name: "topic",
    value: subjects[0] ? `A beginner's guide to ${subjects[0]}` : "",
    maxlength: "200"
  });
  const output = h("div", { class: "trial", "aria-live": "polite" });
  let estimate: string | null = null;
  const writer = current(view, "OPENBLOG_MODEL_WRITER");
  view.context.api
    .presets(Number(current(view, "OPENBLOG_POSTS_PER_WEEK")) || 3)
    .then(({ presets }) => {
      const cost = presets.find(
        (item) => item.models?.OPENBLOG_MODEL_WRITER === writer
      )?.costPerArticle;
      estimate = cost === null || cost === undefined ? null : usd(cost);
    })
    .catch(() => undefined);
  const write = h("button", { type: "button" }, text.write);
  write.addEventListener("click", () => {
    write.disabled = true;
    replaceChildren(output, h("p", { class: "muted" }, text.writing));
    view.context.api
      .startTrial(topic.value.trim() || undefined)
      .then(({ jobId }) => poll(jobId))
      .catch((error: unknown) => {
        replaceChildren(output, h("p", { class: "error" }, text.failed(errorMessage(error))));
        write.disabled = false;
      });
  });
  const poll = (jobId: string): void => {
    const timer = window.setTimeout(() => {
      view.context.api
        .trial(jobId)
        .then((job) => {
          if (job.status === "running") return poll(jobId);
          write.disabled = false;
          showTrial(output, job.result, estimate);
        })
        .catch((error: unknown) => {
          write.disabled = false;
          replaceChildren(output, h("p", { class: "error" }, text.failed(errorMessage(error))));
        });
    }, 2000);
    view.context.onLeave(() => window.clearTimeout(timer));
  };

  const launch = h("button", { type: "button", class: "primary" }, text.launch);
  launch.addEventListener("click", () => {
    launch.disabled = true;
    save(view, { OPENBLOG_SCHEDULER_ENABLED: "true", OPENBLOG_AUTOPILOT: "true" })
      .then(() => view.context.api.completeSetup())
      .then(() => view.context.navigate("#/"))
      .catch((error: unknown) => {
        view.context.toast(errorMessage(error), "bad");
        launch.disabled = false;
      });
  });

  return h(
    "div",
    { class: "card form" },
    h("h1", {}, text.title),
    h("p", { class: "muted" }, text.intro),
    field(text.topic, topic),
    h("div", { class: "actions start" }, write),
    output,
    h("p", { class: "muted" }, text.launchHint),
    h("div", { class: "actions" }, back(view), launch)
  );
}

function showTrial(output: HTMLElement, result: TrialResult, estimate: string | null): void {
  const text = WIZARD.start;
  if (result.error && !result.markdown) {
    replaceChildren(
      output,
      h("p", { class: "error", role: "alert" }, text.failed(result.error.message))
    );
    return;
  }
  const passed = result.status === "awaiting_approval" || result.status === "published";
  const preview = h("article", { class: "preview" });
  // renderMarkdown escapes the model's text and emits only known markup (see markdown.ts).
  preview.innerHTML = renderMarkdown(result.markdown ?? "");
  replaceChildren(
    output,
    h("div", { class: `notice ${passed ? "ok" : "warn"}` }, passed ? text.passed : text.parked),
    h("p", { class: "trial-cost" }, text.cost(usd(result.costUsd), estimate)),
    result.title ? h("h2", {}, result.title) : null,
    result.metaDescription ? h("p", { class: "muted" }, result.metaDescription) : null,
    preview,
    result.violations.length > 0
      ? h(
          "ul",
          { class: "violations" },
          result.violations.map((item) => h("li", {}, item.message))
        )
      : null
  );
}
