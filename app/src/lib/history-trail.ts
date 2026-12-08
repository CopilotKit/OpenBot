import type { AnyRouter, LinkOptions } from "@tanstack/react-router";
import { useRouter } from "@tanstack/react-router";
import type * as React from "react";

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
 */

type Step = { key: string; pathname: string };

const STORAGE = "openbot.history-trail";

let trail = new Map<number, Step>();

type TrailLocation = {
  pathname: string;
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

function save() {
  try {
    sessionStorage.setItem(STORAGE, JSON.stringify([...trail]));
  } catch {
    // No session storage (a sandboxed frame): the trail lasts as long as the page.
  }
}

function load(location: TrailLocation) {
  const [index, step] = stepOf(location);
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE) ?? "[]") as [
      number,
      Step,
    ][];
    const loaded = new Map(saved);
    trail = loaded.get(index)?.key === step.key ? loaded : new Map();
  } catch {
    trail = new Map();
  }
}

function record(location: TrailLocation, pushed: boolean) {
  const [index, step] = stepOf(location);
  if (pushed) {
    for (const ahead of [...trail.keys()]) {
      if (ahead > index) trail.delete(ahead);
    }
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
  record(router.history.location, false);
  return router.history.subscribe(
    ({
      location,
      action,
    }: {
      location: TrailLocation;
      action: { type: string };
    }) => record(location, action.type === "PUSH"),
  );
}

/** Settings and Admin: the screens "Back to app" leaves. Everything else is the app. */
function isOutsideApp(pathname: string): boolean {
  return /^\/(?:settings|admin)(?:\/|$)/.test(pathname);
}

/**
 * Back to the last page of the app before Settings and Admin, through the history: the steps
 * between were all in Settings or Admin. False, and nothing done, when there is no such page in
 * this window's history (Settings opened from a link, in a new window), for the caller to go to its
 * usual place instead.
 */
export function goBackToApp(router: AnyRouter): boolean {
  const here = stepOf(router.history.location)[0];
  for (let index = here - 1; index >= 0; index--) {
    const step = trail.get(index);
    if (!step) return false;
    if (!isOutsideApp(step.pathname)) {
      router.history.go(index - here);
      return true;
    }
  }
  return false;
}

/**
 * Back through the history when the page before this one is `pathname`, so it comes back as it
 * was left. False, and nothing done, when the person came from somewhere else.
 */
export function goBackIfFrom(router: AnyRouter, pathname: string): boolean {
  const here = stepOf(router.history.location)[0];
  if (here === 0 || trail.get(here - 1)?.pathname !== pathname) return false;
  router.history.back();
  return true;
}

/** A plain press that would follow the link in this window, not open it in another. */
function followsHere(event: React.MouseEvent): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

/**
 * The press for a "Back to app" link: back to the page the person left the app from, or, with
 * none in this window's history, the link's own address.
 */
export function useBackToApp(): (event: React.MouseEvent) => void {
  const router = useRouter();
  return (event) => {
    if (followsHere(event) && goBackToApp(router)) event.preventDefault();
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
    if (goBackIfFrom(router, pathname)) event.preventDefault();
  };
}
