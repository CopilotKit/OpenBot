import { sessionStore } from "@openbot/shared/browser-storage";

/**
 * Whether this tab is in a support session, kept in the tab's own storage so a reload keeps it.
 *
 * WHY NOT ASK EVERY TAB. Anybody who isn't in a support session is answered 404 by getSupportSession,
 * and nearly nobody is in one. Asking on every page of every tab would cost every person a request,
 * and a 404 in their console, for nothing. So it is asked only where there is reason to: the server's
 * entry sends the staff member's browser to the app with `?support=entered`, and the tab remembers
 * that here. A tab opened any other way never asks.
 *
 * Two steps, so a link that carries the parameter by mistake ends nothing: `entered` until the server
 * has answered the session, then `live`. A tab that was `live` and finds the session gone shows the
 * ended screen; one that was only `entered` forgets it without a word.
 */
const KEY = "openbot.support-session";

/** The query parameter the server's entry adds to the address it sends the browser to. */
export const SUPPORT_ENTRY_PARAM = "support";
export const SUPPORT_ENTRY_VALUE = "entered";

export type SupportSessionMemory = "entered" | "live" | null;

function read(): SupportSessionMemory {
  try {
    const value = sessionStore().getItem(KEY);
    return value === "entered" || value === "live" ? value : null;
  } catch {
    return null;
  }
}

/** Written only when it changes: the bar notes `live` on every answer the server gives. */
function write(value: "entered" | "live" | null): void {
  if (read() === value) return;
  try {
    if (value === null) sessionStore().removeItem(KEY);
    else sessionStore().setItem(KEY, value);
  } catch {
    // No storage: the tab asks for as long as it is open, and forgets on a reload.
  }
}

/** What this tab remembers. */
export function supportSessionMemory(): SupportSessionMemory {
  return read();
}

/** Whether this tab has reason to ask for a support session. */
export function supportSessionRemembered(): boolean {
  return read() !== null;
}

/** The address carried the entry's parameter: remember to ask. A session already seen stays `live`. */
export function noteSupportEntry(): void {
  if (read() !== "live") write("entered");
}

/** The server answered the session: from now on, its end is shown. */
export function noteSupportSessionLive(): void {
  write("live");
}

/** Nothing more to ask: the session ended, or there never was one. */
export function forgetSupportSession(): void {
  write(null);
}

/** Whether a parsed address's query is the entry's. */
export function isSupportEntry(search: Record<string, unknown> | undefined) {
  return search?.[SUPPORT_ENTRY_PARAM] === SUPPORT_ENTRY_VALUE;
}
