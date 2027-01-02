import type { PanelPlace } from "./panel-path";

/*
 * THE SIDE PANEL LIVES IN THE ADDRESS. Whatever the new design's frame opens beside the page (Bot
 * settings and each of its pages, a Bot's plan and its tabs, Workspace, Files and links, the canvas,
 * the computer, Explore Bots, artifacts, People in a shared conversation, a subthread's Participants,
 * the phone's lists) is named
 * in the page's query, so a reload, a copied link and the browser's Back and Forward all show what
 * the person saw. One rule for every panel: the provider writes the address as a panel opens, moves
 * or closes (side-panel.tsx), and reopens the panel an address names through its entry in
 * `PANEL_ADDRESSES` (panel-addresses.tsx).
 *
 * The leaders keep an open side panel in its page's address the same way: GitHub Projects opens an
 * item's side panel from a deep link ("Automatically open an item in the side-panel via deep link",
 * github.blog changelog, 2023-01-05), Jira's list opens an issue's side panel with
 * `?selectedIssue=<key>` (community.atlassian.com), Notion's side peek has its own link, and a Slack
 * thread's link is its channel's with the thread in its query. Read 1 Jan 2027.
 *
 * Opening a panel where none was open adds one step to the browser's history, so Back closes it, as
 * the common pattern for panels and dialogs kept in the URL has it (push on open, Back dismisses:
 * MDN "Working with the History API", SvelteKit "Shallow routing"). Moving inside the open panel
 * (a page of Bot settings, another tab, another panel from a row) replaces that step: the panel's own
 * Back (panel-path.ts) walks inside it, so the browser's Back leaves the panel in one press. Closing
 * takes the panel off the address in place.
 */

/** Every panel the frame opens, by name. A panel named here must have an entry in `PANEL_ADDRESSES`. */
export const PANEL_NAMES = [
  "bot-settings",
  "plan",
  "plan-record",
  "routines",
  "proactivity",
  "bot-admin-routines",
  "bot-admin-routine",
  "workspace",
  "explore-bots",
  "artifacts",
  "artifact",
  "shared-people",
  "participants",
  "computer",
  "canvas",
  "files",
  "file",
  "chats",
  "bots",
] as const;

export type PanelName = (typeof PANEL_NAMES)[number];

export function isPanelName(value: unknown): value is PanelName {
  return (
    typeof value === "string" &&
    (PANEL_NAMES as readonly string[]).includes(value)
  );
}

/** The query parameters a panel's address uses: which panel, its Bot, its view, its one thing, its tab. */
export const PANEL_PARAMS = {
  name: "panel",
  bot: "panelBot",
  view: "panelView",
  item: "panelItem",
  tab: "panelTab",
} as const;

type Param = (typeof PANEL_PARAMS)[keyof typeof PANEL_PARAMS];

/** A panel as its address names it. */
export type PanelAddress = {
  name: PanelName;
  bot: string | null;
  view: string | null;
  item: string | null;
  tab: string | null;
};

/** The address of a panel shown at `place`, on the tab `tab` where it has tabs. */
export function addressOf(
  place: PanelPlace,
  tab: string | null = null,
): PanelAddress | null {
  if (!isPanelName(place.name)) return null;
  const arg = place.view?.arg;
  return {
    name: place.name,
    bot: place.bot,
    view: place.view?.screen ?? null,
    item: arg === null || arg === undefined ? null : String(arg),
    tab,
  };
}

/**
 * A value of the query as the router parsed it. The router reads `123` as a number and `true` as a
 * boolean, so a value typed by hand into a link is read back as the words it was.
 */
function text(value: unknown): string | null {
  if (typeof value === "string") return value === "" ? null : value;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  return null;
}

/** The panel an address names, or null for none (or a name no panel has). */
export function readAddress(
  search: Record<string, unknown>,
): PanelAddress | null {
  const name = text(search[PANEL_PARAMS.name]);
  if (!isPanelName(name)) return null;
  return {
    name,
    bot: text(search[PANEL_PARAMS.bot]),
    view: text(search[PANEL_PARAMS.view]),
    item: text(search[PANEL_PARAMS.item]),
    tab: text(search[PANEL_PARAMS.tab]),
  };
}

/** One string per panel address, to tell two apart. Empty for no panel. */
export function addressKey(address: PanelAddress | null): string {
  if (!address) return "";
  return [address.name, address.bot, address.view, address.item, address.tab]
    .map((part) => part ?? "")
    .join("\u0000");
}

/** `search` naming `address`, or no panel at all; every other parameter kept. */
export function searchWith(
  search: Record<string, unknown>,
  address: PanelAddress | null,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...search };
  for (const param of Object.values(PANEL_PARAMS)) delete next[param];
  if (!address) return next;
  const set = (param: Param, value: string | null) => {
    if (value !== null) next[param] = value;
  };
  set(PANEL_PARAMS.name, address.name);
  set(PANEL_PARAMS.bot, address.bot);
  set(PANEL_PARAMS.view, address.view);
  set(PANEL_PARAMS.item, address.item);
  set(PANEL_PARAMS.tab, address.tab);
  return next;
}

/** The conversation a page's path is, where it is one (`/channel/<id>`, `/group/<id>`), else null. */
export function chatOfPath(pathname: string): string | null {
  const match = /^\/(?:channel|group)\/([^/?#]+)\/?$/.exec(pathname);
  const id = match?.[1];
  // `/channel/new` is New chat, not a conversation.
  return id && id !== "new" ? decodeURIComponent(id) : null;
}
