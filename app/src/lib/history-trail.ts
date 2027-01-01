import { sessionStore } from "@openbot/shared/browser-storage";
import type { AnyRouter, LinkOptions } from "@tanstack/react-router";
import { useRouter } from "@tanstack/react-router";
import type * as React from "react";
import { inSettings } from "@/components/settings-frame/places";
import { isPlainClick } from "@/lib/link-clicks";

/**
 * Where this window has been, one address per step of its history, so a Back link can go back to
 * where the person came from.
 *
 * WHY. A Back link with a fixed address goes forward to that address, not back. Settings' "Back to
 * app" was a link to Home, so a person who opened Settings from a conversation and pressed it
 * landed on the list of conversations, not on the conversation. A browser cannot say what is at
 * an earlier step of its history, only how many steps there are, so the router's own steps are
 * written down here as they happen: TanStack Router numbers each one (`__TSR_index`) and keys it
 * (`__TSR_key`), a push throws away the steps ahead of it, a replace rewrites the one it is on.
 *
 * Kept in the tab's session storage, so a reload in Settings still knows the conversation before
 * it. A trail whose step for here has another key is another history's, and starts over.
 *
 * A step also says which conversation it was opened from, when it was opened by a press inside one
 * (`opener`): a card the Bot drew, a reply's menu, a notice in the chat, the Bot's panel beside it.
 * FOUND ON A DOGFOOD OF 1.2.14: Report a problem with this response opened a screen with no way
 * back, and the same was true of every page a conversation opened (a Bot's page, Memory, an app's
 * key form, a skill): either no Back at all, or a Back to the page's parent (Apps, Skills, Setup),
 * never to the conversation. A page opened from a conversation now goes back to it (`PageShell`'s
 * Back bar, `useOpenedFrom`), as a dialog opened over a chat closes back onto it in every assistant.
 */

type Step = {
  key: string;
  pathname: string;
  /** The conversation this step was opened from, by a press inside it. */
  opener?: string;
};

const STORAGE = "openbot.history-trail";
/** The press inside a conversation that may open a page, kept across a whole page load. */
const OPENING_STORAGE = "openbot.history-opening";
/**
 * How long a press inside a conversation may take to open its page: some wait on the server first
 * (an app's Connect that turns out to need a key). Any press or key outside the conversation puts it
 * down before then, so the sidebar never opens a page "from" the conversation.
 */
const OPENING_MS = 10_000;

let trail = new Map<number, Step>();

type Opening = { key: string; pathname: string; at: number };
let opening: Opening | null = null;

type TrailLocation = {
  pathname: string;
  search?: string;
  state: { __TSR_index?: number; __TSR_key?: string; key?: string };
};

function stepOf(location: TrailLocation): [number, Step] {
  return [
    location.state.__TSR_index ?? 0,
    {
      key: location.state.__TSR_key ?? location.state.key ?? "",
      pathname: location.pathname,
    },
  ];
}

/** A conversation's own address: one Bot's, or a group's. Not New conversation. */
export function isConversationPath(pathname: string): boolean {
  return /^\/(?:channel|group)\/(?!new$)[^/]+$/.test(pathname);
}

function save() {
  try {
    sessionStore().setItem(STORAGE, JSON.stringify([...trail]));
  } catch {
    // No session storage (a sandboxed frame): the trail lasts as long as the page.
  }
}

function setOpening(next: Opening | null) {
  opening = next;
  try {
    if (next) sessionStore().setItem(OPENING_STORAGE, JSON.stringify(next));
    else sessionStore().removeItem(OPENING_STORAGE);
  } catch {
    // As `save`.
  }
}

function freshOpening(): Opening | null {
  return opening && Date.now() - opening.at <= OPENING_MS ? opening : null;
}

function load(location: TrailLocation) {
  const [index, step] = stepOf(location);
  try {
    const saved = JSON.parse(sessionStore().getItem(STORAGE) ?? "[]") as [
      number,
      Step,
    ][];
    const loaded = new Map(saved);
    trail = loaded.get(index)?.key === step.key ? loaded : new Map();
    opening = JSON.parse(sessionStore().getItem(OPENING_STORAGE) ?? "null");
  } catch {
    trail = new Map();
    opening = null;
  }
  /*
   * A whole page load from a press inside a conversation (Reconnect, Connect your AI: each loads
   * the page afresh to read the AI connection again). The new page is its history's first step to
   * the router, which knows nothing of the conversation a step behind it in the browser's, so the
   * press says where it was: that step is the conversation, and this one was opened from it.
   */
  const from = freshOpening();
  if (from && trail.size === 0) {
    trail.set(index - 1, { key: from.key, pathname: from.pathname });
    trail.set(index, { ...step, opener: from.pathname });
  }
  setOpening(null);
}

function record(location: TrailLocation, action: string) {
  const [index, step] = stepOf(location);
  const was = trail.get(index);
  if (action === "PUSH") {
    for (const ahead of [...trail.keys()]) {
      if (ahead > index) trail.delete(ahead);
    }
    const from = freshOpening();
    const before = trail.get(index - 1);
    if (from && before?.key === from.key && before.pathname === from.pathname)
      step.opener = from.pathname;
    setOpening(null);
  } else if (was && (action === "REPLACE" || was.key === step.key)) {
    // The same step: rewritten in place (its search, a hash), or gone back or forward to.
    step.opener = was.opener;
  }
  trail.set(index, step);
  save();
}

/**
 * Starts writing down the router's steps. Called once, where the router is made. A router made
 * with no window (a test that imports it before its page exists) has no history yet, and there is
 * nothing to follow.
 */
export function followHistory(router: AnyRouter): () => void {
  if (!router.history) return () => {};
  load(router.history.location);
  record(router.history.location, "LOAD");
  /*
   * A press or a key anywhere puts down a press inside a conversation, before the conversation's
   * own handler (`useOpensFromHere`, React's, on the app's root) picks it up again for a press
   * that is inside it. The document's capture runs first.
   */
  const putDown = () => {
    opening = null;
  };
  document.addEventListener("click", putDown, true);
  document.addEventListener("keydown", putDown, true);
  const stop = router.history.subscribe(
    ({
      location,
      action,
    }: {
      location: TrailLocation;
      action: { type: string };
    }) => record(location, action.type),
  );
  return () => {
    stop();
    document.removeEventListener("click", putDown, true);
    document.removeEventListener("keydown", putDown, true);
  };
}

/**
 * For a conversation's pane: a press inside it marks the page it opens, if it opens one, as opened
 * from this conversation (`Step.opener`). Kept across a whole page load, as the press may make one.
 * Pass as `onClickCapture`; Enter on a link is a click too.
 */
export function useOpensFromHere(): (event: React.MouseEvent) => void {
  const router = useRouter({ warn: false });
  return (event) => {
    if (!router || !followsHere(event)) return;
    const [, step] = stepOf(router.history.location);
    if (!isConversationPath(step.pathname)) return;
    setOpening({ key: step.key, pathname: step.pathname, at: Date.now() });
  };
}

/**
 * The conversation this page was opened from, while it is the step before this one: its Back goes
 * back to it. Null for a page reached any other way (the sidebar, a link, typed in).
 */
export function useOpenedFrom(): string | null {
  const router = useRouter({ warn: false });
  if (!router) return null;
  const [here, step] = stepOf(router.history.location);
  const opener =
    trail.get(here)?.key === step.key ? trail.get(here)?.opener : undefined;
  if (!opener || trail.get(here - 1)?.pathname !== opener) return null;
  return opener;
}

/**
 * The pages drawn as tabs, each tab a page of its own with an address: a Bot's (Overview,
 * Proactivity, Settings: `BotTabs`) and the Chief of Staff's (its page, All tasks and
 * Made, linked from its header). Each answers the page's own address for one of its tabs' addresses, and
 * nothing for any other.
 */
const TABBED_PAGES: ((pathname: string) => string | null)[] = [
  (pathname) =>
    /^(\/bots\/(?!templates$)[^/]+)(?:\/(?:proactivity|settings))?$/.exec(
      pathname,
    )?.[1] ?? null,
  (pathname) =>
    /^(\/chief-of-staff)(?:\/(?:tasks|made))?$/.exec(pathname)?.[1] ?? null,
];

/** The page `pathname` is one tab of, by the page's own address; null for any other address. */
export function tabbedPageOf(pathname: string): string | null {
  for (const page of TABBED_PAGES) {
    const found = page(pathname);
    if (found) return found;
  }
  return null;
}

/**
 * The tab a screen under a tabbed page was opened from, for its Back to go to: the last tab of
 * `pathname`'s page in this window's history, while every step since was on that page or a screen
 * under it. Null when `pathname` is no tab, or the person came from elsewhere (a link, the sidebar,
 * a new window), for the Back to go to its own tab.
 *
 * WHY. A Back with a fixed address goes to one tab, whichever the screen was opened from. A Bot's
 * Settings tab (Proactivity 2, decision 10) holds Skills, Setup and the rest, whose Back went to
 * Overview; Apps opens from Settings and from Proactivity; the Chief of Staff's Settings opens from
 * Chat, Tasks and Made and went back to Chat. Back returns to where the person was, as the browser's
 * own Back does and as Android's back stack keeps each tab's place.
 */
export function tabCameFrom(
  router: AnyRouter,
  pathname: string,
): string | null {
  const page = tabbedPageOf(pathname);
  if (!page || !router.history) return null;
  const here = stepOf(router.history.location)[0];
  for (let index = here - 1; trail.has(index); index--) {
    const step = trail.get(index);
    if (!step) return null;
    if (tabbedPageOf(step.pathname) === page) return step.pathname;
    if (!step.pathname.startsWith(`${page}/`)) return null;
  }
  return null;
}

/**
 * Settings and Admin: the screens "Back to app" leaves. Everything else is the app. Where the new
 * design is drawn, Settings' pages at other addresses too (your invitations, Connectors, Memory,
 * Skills: `inSettings`), which it draws in Settings' frame; today's app draws them as the app's.
 */
export function isOutsideApp(pathname: string): boolean {
  if (
    typeof document !== "undefined" &&
    document.documentElement.hasAttribute("data-redesign")
  )
    return inSettings(pathname);
  return /^\/(?:settings|admin)(?:\/|$)/.test(pathname);
}

/**
 * Back to the last page of the app before Settings and Admin, through the history: the steps
 * between were all in Settings or Admin. False, and nothing done, when there is no such page in
 * this window's history (Settings opened from a link, in a new window), for the caller to go to its
 * usual place instead.
 */
export function goBackToApp(router: AnyRouter, expected?: string): boolean {
  const here = stepOf(router.history.location)[0];
  // Down to a step before the router's first, where a whole page load left one (`load`).
  for (let index = here - 1; trail.has(index); index--) {
    const step = trail.get(index);
    if (!step) return false;
    if (!isOutsideApp(step.pathname)) {
      if (expected && step.pathname !== expected) return false;
      router.history.go(index - here);
      return true;
    }
  }
  return false;
}

/**
 * The last page of the app before Settings and Admin in this window's history, as `goBackToApp`
 * finds it, without going there: where the new design's Settings says its Back leads ("‹ Home").
 * Null when there is none (Settings opened from a link, in a new window).
 */
export function appPageBeforeSettings(router: AnyRouter): string | null {
  if (!router.history) return null;
  const here = stepOf(router.history.location)[0];
  for (let index = here - 1; trail.has(index); index--) {
    const step = trail.get(index);
    if (!step) return null;
    if (!isOutsideApp(step.pathname)) return step.pathname;
  }
  return null;
}

/**
 * The page before this one in this window's history, as the router went there: where a page with no
 * place of its own to go back to (an address that leads nowhere, a conversation that was deleted)
 * says its Back leads. Null when there is none (the address was opened from a link, in a new window).
 */
export function pageBefore(router: AnyRouter): string | null {
  if (!router.history) return null;
  const here = stepOf(router.history.location)[0];
  return trail.get(here - 1)?.pathname ?? null;
}

/**
 * Back through the history when the page before this one is `pathname`, so it comes back as it
 * was left. False, and nothing done, when the person came from somewhere else.
 *
 * With a `hash`, the step gone back to is then given it, in place: a place inside that page, such
 * as the reply a report was about (`#message-…`, which the conversation lands on). Going back alone
 * opened the conversation at its end, wherever the reply was.
 */
export function goBackIfFrom(
  router: AnyRouter,
  pathname: string,
  hash?: string,
): boolean {
  const here = stepOf(router.history.location)[0];
  if (trail.get(here - 1)?.pathname !== pathname) return false;
  if (hash) {
    const stop = router.history.subscribe(
      ({ location }: { location: TrailLocation }) => {
        stop();
        if (location.pathname !== pathname) return;
        void router.navigate({
          href: `${location.pathname}${location.search}#${hash}`,
          replace: true,
        });
      },
    );
  }
  router.history.back();
  return true;
}

/**
 * Leaves this page for the one `link` names, as its Back link would, with nothing pressed: after a
 * report is sent, say. Back through the history when that page is the one before this; otherwise
 * to it in this page's place, so the browser's Back doesn't return to a page that is finished.
 */
export function leaveFor(router: AnyRouter, link: LinkOptions): void {
  const { pathname } = router.buildLocation(link as never);
  const hash = typeof link.hash === "string" ? link.hash : undefined;
  if (!goBackIfFrom(router, pathname, hash))
    void router.navigate({ ...link, replace: true } as never);
}

/**
 * Where a page's Cancel goes, and where it goes once its work is done (a key saved): back to the
 * conversation it was opened from (`useOpenedFrom`), as its Back bar does, or else `link`, its
 * usual place. `onClick` goes for the link; `leave` goes with nothing pressed.
 */
export function useWayOut(link: LinkOptions): {
  link: LinkOptions;
  onClick: ((event: React.MouseEvent) => void) | undefined;
  leave: () => Promise<void>;
} {
  const router = useRouter();
  const opener = useOpenedFrom();
  const out = opener ? ({ to: opener } as LinkOptions) : link;
  const onClick = useBackTo(out);
  return {
    link: out,
    onClick,
    leave: async () => {
      if (opener) leaveFor(router, out);
      else await router.navigate(link as never);
    },
  };
}

/** A plain press that would follow the link in this window, not open it in another. */
function followsHere(event: React.MouseEvent): boolean {
  return isPlainClick(event);
}

/**
 * The press for a "Back to app" link: back to the page the person left the app from, or, with
 * none in this window's history, the link's own address.
 */
export function useBackToApp(
  expected?: string,
): (event: React.MouseEvent) => void {
  const router = useRouter();
  return (event) => {
    if (followsHere(event) && goBackToApp(router, expected))
      event.preventDefault();
  };
}

/**
 * The press for a Back link that names where it goes (a Bot's page, Setup, Templates): back through
 * the history when that is the page before this one, so it comes back as it was left and Forward
 * still works; the link's own address otherwise. Nothing where no router is drawn.
 */
export function useBackTo(
  link: LinkOptions | undefined,
): ((event: React.MouseEvent) => void) | undefined {
  const router = useRouter({ warn: false });
  if (!router || !link) return undefined;
  return (event) => {
    if (!followsHere(event)) return;
    const { pathname } = router.buildLocation(link as never);
    const hash = typeof link.hash === "string" ? link.hash : undefined;
    if (goBackIfFrom(router, pathname, hash)) event.preventDefault();
  };
}
