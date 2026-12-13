// The rules a Bot's task in the person's own browser is held to, apart from Chrome: which addresses it may open, which
// tab it may use, and how much of a page it gets back. Pure, so a test reads them against real addresses.
import type { RecorderBrowserTask } from "../../shared/generated/recorder";
import { siteOf } from "../../shared/sites";

/** The most visible text a page answer carries (the API's RecorderBrowserPage.text). */
export const PAGE_TEXT_MAX = 20_000;
/** The most things on a page a Bot can click or type into that one answer lists. */
export const PAGE_ELEMENTS_MAX = 200;
/** The longest error a result carries (RecorderBrowserTaskResult.error). */
export const ERROR_MAX = 1_000;
/** How long after Stop a conversation's tasks are still answered stopped: the Bot is told not to try again, and a task
 * it sent before it heard so is stopped too. After that, a new ask from the person starts afresh. */
export const STOPPED_FOR_MS = 5 * 60_000;
/** How long after Don't allow the same conversation's tasks are answered declined without asking again. */
export const DECLINED_FOR_MS = 2 * 60_000;

/** The actions this Recorder knows. A newer OpenBot may send one it doesn't: it is refused, with a word to update. */
export const KNOWN_ACTIONS = ["open", "read", "click", "type"] as const;
export type KnownAction = (typeof KNOWN_ACTIONS)[number];

export function isKnownAction(action: string): action is KnownAction {
  return (KNOWN_ACTIONS as readonly string[]).includes(action);
}

/** What the Recorder answers when it could not do a task, in plain words the Bot passes on. */
export const REFUSED = {
  update:
    "This OpenBot Recorder doesn't know how to do that yet. Ask the person to update OpenBot Recorder.",
  address:
    "That address can't be opened in the person's browser. Only http and https pages can.",
  openbot:
    "A Bot can't use OpenBot itself through the person's browser. Ask the person to do it in OpenBot.",
  otherSite: (site: string, want: string) =>
    `The tab is on ${site}, not ${want}. Ask the person to allow ${site} first.`,
  notOurTab:
    "That tab isn't one this Bot opened in this conversation. Open the page first.",
  tabGone: "That tab was closed. Open the page again.",
  missing:
    "That element isn't on the page any more. Read the page again and pick it from the new list.",
  renamed: (now: string, want: string) =>
    `That element is now called "${now}", not "${want}". Read the page again before you act on it.`,
  password:
    "That's a password field. A Bot never types into one. Ask the person to type it themselves.",
  covered:
    "Something else on the page covers that element, such as a banner or a dialog. Read the page again.",
  noText: "Say what to type.",
  busy: "Another program is already controlling that tab. Try again once it has finished.",
  slow: "The page didn't finish loading in time. Read it again in a moment.",
} as const;

/** The site of an address a Bot may open in the person's browser: an http or https address, else null. */
export function openableSite(url: string | undefined): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return siteOf(parsed.toString());
}

/** Whether `url` is on `site`, the registrable domain the person approved for the task. */
export function onSite(url: string | undefined, site: string): boolean {
  const actual = openableSite(url);
  return actual !== null && actual === site.trim().toLowerCase();
}

/** Whether `url` is the connected OpenBot itself: a Bot never acts in OpenBot as the person (it could answer its own
 * approvals there). The same origin only: another app on the same site is the person's to allow. */
export function isOpenBotItself(
  url: string | undefined,
  openbotUrl: string,
): boolean {
  if (!url) return false;
  try {
    return new URL(url).origin === new URL(openbotUrl).origin;
  } catch {
    return false;
  }
}

/** A page's visible text cut to what one answer carries, and whether it was cut. */
export function clipText(text: string): { text: string; truncated: boolean } {
  const tidy = text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (tidy.length <= PAGE_TEXT_MAX) return { text: tidy, truncated: false };
  return { text: tidy.slice(0, PAGE_TEXT_MAX), truncated: true };
}

/** An error cut to what a result carries. */
export function clipError(error: string): string {
  return error.length <= ERROR_MAX
    ? error
    : `${error.slice(0, ERROR_MAX - 1)}…`;
}

/** Why a task can't run at all, before anything is touched, or null. */
export function refuseTask(
  task: Pick<RecorderBrowserTask, "action" | "url" | "site">,
  openbotUrl: string,
): string | null {
  if (!isKnownAction(task.action)) return REFUSED.update;
  if (task.action === "open") {
    const site = openableSite(task.url);
    if (site === null) return REFUSED.address;
    if (isOpenBotItself(task.url, openbotUrl)) return REFUSED.openbot;
    if (site !== task.site.trim().toLowerCase())
      return REFUSED.otherSite(site, task.site);
  }
  return null;
}
