import { ApiError, type ApiClient } from "./api.js";
import { h } from "./dom.js";
import type { Poller } from "./state.js";

/** What every view gets: the API, the key store, notifications and the view's cleanup. */
export interface ViewContext {
  api: ApiClient;
  keys: { get(): string | undefined; set(value: string): void; clear(): void };
  toast(message: string, tone?: "ok" | "bad"): void;
  navigate(hash: string): void;
  /** Pollers and listeners registered here stop when the view is left. */
  onLeave(cleanup: () => void): void;
  /** Starts a poller that stops when the view is left. */
  track(poller: Poller): Poller;
  /** Called by a view when the API refuses the key: back to the key screen. */
  unauthorized(): void;
}

/** A readable message for a failed call, with the API's code when it has one. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return error.status === 0 ? error.message : `${error.message} (${error.code})`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Runs `action` with the button disabled and shows the outcome; a 401 goes to the key screen. */
export async function withBusy<T>(
  context: ViewContext,
  button: HTMLButtonElement,
  action: () => Promise<T>
): Promise<T | undefined> {
  const label = button.textContent;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  try {
    return await action();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) context.unauthorized();
    else context.toast(errorMessage(error), "bad");
    return undefined;
  } finally {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    button.textContent = label;
  }
}

export const errorBox = (message: string): HTMLElement =>
  h("div", { class: "notice bad", role: "alert" }, message);
