import { createApiClient } from "./api.js";
import { errorMessage, type ViewContext } from "./context.js";
import { h, replaceChildren } from "./dom.js";
import { parseRoute, type BrowserStorage } from "./state.js";
import { renderBlog } from "./views/blog.js";
import { renderCalendar } from "./views/calendar.js";
import { renderStats } from "./views/stats.js";
import { renderHome } from "./views/home.js";
import { renderNewRun } from "./views/new-run.js";
import { renderRun } from "./views/run.js";
import { renderRuns } from "./views/runs.js";
import { renderSettings } from "./views/settings.js";
import { renderSetup } from "./views/setup.js";
import { renderTopics } from "./views/topics.js";
import { renderWizard } from "./views/wizard.js";

const storage = ((): BrowserStorage | undefined => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
})();

const api = createApiClient({});
let signedIn = false;

const main = document.getElementById("main")!;
const toasts = document.getElementById("toasts")!;
const signOut = document.getElementById("sign-out") as HTMLButtonElement;
const version = document.getElementById("version")!;
const themeButton = document.getElementById("theme") as HTMLButtonElement;

let cleanups: Array<() => void> = [];
const leave = (): void => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
};

function toast(message: string, tone: "ok" | "bad" = "ok"): void {
  const item = h(
    "div",
    { class: `toast ${tone}`, role: tone === "bad" ? "alert" : "status" },
    message
  );
  toasts.append(item);
  setTimeout(() => item.remove(), tone === "bad" ? 8000 : 4000);
}

const context: ViewContext = {
  api,
  toast,
  navigate(hash) {
    if (location.hash === hash) void render();
    else location.hash = hash;
  },
  onLeave(cleanup) {
    cleanups.push(cleanup);
  },
  track(poller) {
    cleanups.push(() => poller.stop());
    return poller;
  },
  unauthorized() {
    signedIn = false;
    toast("Your session ended; sign in again.", "bad");
    void render();
  }
};

async function render(): Promise<void> {
  leave();
  if (!signedIn) {
    try {
      const session = await api.session();
      signedIn = session.authenticated;
      if (!signedIn) {
        signOut.hidden = true;
        renderSetup(main, context, session, () => {
          signedIn = true;
          void render();
        });
        return;
      }
    } catch (error) {
      replaceChildren(main, h("p", { class: "error", role: "alert" }, errorMessage(error)));
      return;
    }
  }
  signOut.hidden = false;
  const route = parseRoute(location.hash);
  // Until the wizard is done, the home page is the wizard (ADR-057).
  if (route.name === "home") {
    try {
      if (!(await api.session()).setupCompleted) {
        location.hash = "#/setup";
        return;
      }
    } catch {
      // the home page reports the error itself
    }
  }
  document.querySelectorAll<HTMLAnchorElement>("nav a").forEach((link) => {
    const section = route.name === "run" ? "runs" : route.name === "setup" ? "home" : route.name;
    const current = link.dataset.nav === section;
    if (current) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  switch (route.name) {
    case "home":
      renderHome(main, context);
      break;
    case "setup":
      renderWizard(main, context, route.step);
      break;
    case "runs":
      renderRuns(main, context);
      break;
    case "new-run":
      renderNewRun(main, context);
      break;
    case "run":
      renderRun(main, context, route.id);
      break;
    case "topics":
      renderTopics(main, context);
      break;
    case "settings":
      renderSettings(main, context);
      break;
    case "blog":
      renderBlog(main, context);
      break;
    case "calendar":
      renderCalendar(main, context);
      break;
    case "stats":
      renderStats(main, context);
      break;
    default:
      replaceChildren(
        main,
        h("h1", {}, "Not found"),
        h("p", {}, h("a", { href: "#/runs" }, "Back to the runs"))
      );
  }
  main.focus({ preventScroll: true });
}

// Theme: follows the system unless the viewer picked one; the choice stays in this browser.
const THEMES = ["auto", "light", "dark"] as const;
function applyTheme(theme: (typeof THEMES)[number]): void {
  if (theme === "auto") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.dataset.theme = theme;
  themeButton.textContent = `Theme: ${theme}`;
  try {
    storage?.setItem("openblog.theme", theme);
  } catch {
    // not remembered
  }
}
let theme: (typeof THEMES)[number] = "auto";
try {
  const stored = storage?.getItem("openblog.theme");
  if (stored === "light" || stored === "dark") theme = stored;
} catch {
  // default
}
applyTheme(theme);
themeButton.addEventListener("click", () => {
  theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length]!;
  applyTheme(theme);
});

signOut.addEventListener("click", () => {
  void api
    .logout()
    .catch(() => undefined)
    .finally(() => {
      signedIn = false;
      void render();
    });
});

api
  .version()
  .then((info) => {
    version.textContent = `v${info.version}`;
  })
  .catch(() => undefined);

window.addEventListener("hashchange", () => void render());
void render();
