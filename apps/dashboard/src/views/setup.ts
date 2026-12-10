import { ApiError, createApiClient } from "../api.js";
import { errorMessage, type ViewContext } from "../context.js";
import { field, h, replaceChildren } from "../dom.js";

/**
 * The key screen. On the first start the server generated a key and offers it once to a browser
 * on the same machine (`GET /setup/api-key`, ADR-047): it is shown here and kept in this browser.
 * Otherwise the operator pastes the key (from `OPENBLOG_API_KEY` or the data directory).
 */
export async function renderSetup(
  root: HTMLElement,
  context: ViewContext,
  done: () => void
): Promise<void> {
  replaceChildren(root, h("p", { class: "muted" }, "Checking the server…"));

  let generated: string | null = null;
  try {
    generated = await context.api.firstRunKey();
  } catch {
    generated = null;
  }

  const keyInput = h("input", {
    name: "apiKey",
    type: "password",
    autocomplete: "off",
    spellcheck: "false",
    required: "true"
  });
  const submit = h("button", { type: "submit", class: "primary" }, "Continue");
  const message = h("p", { class: "error", role: "alert" });
  const form = h(
    "form",
    { class: "card form narrow" },
    field(
      "API key",
      keyInput,
      "Sent as a Bearer token to this server only, and kept in this browser until you sign out."
    ),
    message,
    h("div", { class: "actions" }, submit)
  );

  if (generated) {
    keyInput.value = generated;
    keyInput.type = "text";
    keyInput.readOnly = true;
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const key = keyInput.value.trim();
    if (!key) {
      message.textContent = "Enter the API key.";
      return;
    }
    submit.disabled = true;
    message.textContent = "";
    // Checked with a call that needs the key before it is kept.
    const probe = createApiClient({ getKey: () => key });
    probe
      .listRuns(1)
      .then(() => {
        context.keys.set(key);
        done();
      })
      .catch((error: unknown) => {
        message.textContent =
          error instanceof ApiError && error.status === 401
            ? "This key is not valid for this server."
            : errorMessage(error);
      })
      .finally(() => {
        submit.disabled = false;
      });
  });

  replaceChildren(
    root,
    h(
      "section",
      { class: "setup" },
      h("h1", {}, generated ? "Welcome to OpenBlogAgent" : "Sign in"),
      generated
        ? h(
            "div",
            { class: "notice warn" },
            h(
              "p",
              {},
              h(
                "strong",
                {},
                "This is the API key the server generated on its first start. It is shown only once."
              )
            ),
            h(
              "p",
              {},
              "Copy it to your password manager now: other browsers and the CLI over HTTP need it. It is stored in the data directory (",
              h("code", {}, "api-key"),
              ") and can be replaced with ",
              h("code", {}, "openblog api-key rotate"),
              "."
            )
          )
        : h(
            "p",
            { class: "muted" },
            "Enter the server's API key: the value of ",
            h("code", {}, "OPENBLOG_API_KEY"),
            ", or the content of the ",
            h("code", {}, "api-key"),
            " file in the data directory."
          ),
      form
    )
  );
  keyInput.focus();
  if (generated) keyInput.select();
}
