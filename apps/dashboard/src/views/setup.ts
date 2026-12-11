import { ApiError, type SessionState } from "../api.js";
import { errorMessage, type ViewContext } from "../context.js";
import { field, h, replaceChildren } from "../dom.js";

const MIN_PASSWORD = 10;

/**
 * The door (ADR-056). A server without an owner asks for the setup code printed in its log and a
 * new password; afterwards the password signs in. Signing in sets a session cookie this page
 * cannot read; nothing secret is kept in the browser's storage.
 */
export function renderSetup(
  root: HTMLElement,
  context: ViewContext,
  session: SessionState,
  done: () => void
): void {
  const message = h("p", { class: "error", role: "alert" });
  const submit = h(
    "button",
    { type: "submit", class: "primary" },
    session.claimed ? "Sign in" : "Continue"
  );
  const password = h("input", {
    name: "password",
    type: "password",
    autocomplete: session.claimed ? "current-password" : "new-password",
    required: "true"
  });

  if (session.claimed) {
    const form = h(
      "form",
      { class: "card form narrow", novalidate: "true" },
      field("Password", password),
      message,
      h("div", { class: "actions" }, submit)
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      send(() => context.api.login(password.value));
    });
    replaceChildren(
      root,
      h(
        "section",
        { class: "setup" },
        h("h1", {}, "Sign in"),
        h(
          "p",
          { class: "muted" },
          "Forgot it? Run ",
          h("code", {}, "docker exec <container> node apps/cli/dist/index.js password reset"),
          " and use the new setup code from the container log."
        ),
        form
      )
    );
    password.focus();
    return;
  }

  const code = h("input", {
    name: "code",
    type: "text",
    autocomplete: "off",
    autocapitalize: "characters",
    spellcheck: "false",
    placeholder: "ABCD-EFGH-JKMN",
    required: "true"
  });
  const confirm = h("input", {
    name: "confirm",
    type: "password",
    autocomplete: "new-password",
    required: "true"
  });
  const form = h(
    "form",
    { class: "card form narrow", novalidate: "true" },
    field(
      "Setup code",
      code,
      "Printed in the container log when the server starts: docker logs <container>."
    ),
    field("Choose a password", password, `At least ${MIN_PASSWORD} characters.`),
    field("Repeat the password", confirm),
    message,
    h("div", { class: "actions" }, submit)
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!code.value.trim()) {
      message.textContent = "Enter the setup code from the container log.";
      return;
    }
    if (password.value.length < MIN_PASSWORD) {
      message.textContent = `Choose a password of at least ${MIN_PASSWORD} characters.`;
      return;
    }
    if (password.value !== confirm.value) {
      message.textContent = "The two passwords differ.";
      return;
    }
    send(() => context.api.claim(code.value.trim(), password.value));
  });
  replaceChildren(
    root,
    h(
      "section",
      { class: "setup" },
      h("h1", {}, "Welcome to OpenBlogAgent"),
      h(
        "p",
        {},
        "First, prove this server is yours and choose a password. The setup code is in the log of the container: run ",
        h("code", {}, "docker logs <container>"),
        " where you started it."
      ),
      form
    )
  );
  code.focus();

  function send(action: () => Promise<SessionState>): void {
    submit.disabled = true;
    message.textContent = "";
    action()
      .then(() => done())
      .catch((error: unknown) => {
        message.textContent =
          error instanceof ApiError && error.status === 401 && session.claimed
            ? "Wrong password."
            : errorMessage(error);
      })
      .finally(() => {
        submit.disabled = false;
      });
  }
}
