import { useRouterState } from "@tanstack/react-router";
import {
  type MouseEvent,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";

/**
 * THE SKIP LINKS: the first stops of every screen in the new design's frame, drawn out of sight until
 * the keyboard reaches them (WCAG 2.4.1 Bypass Blocks, technique G1: a link at the top of the page
 * that moves the focus past the repeated navigation to the content).
 *
 * The design's rule (HANDOFF "Keyboard map", Tab at the start of the page): on Home, to the message
 * box; in a conversation, to the messages, then the requests when there are any and the message box
 * when it takes words; in Inbox and in Settings, to the page's own content. Moving the focus never
 * writes a `#fragment` into the address, so Back stays where it was ("no new URL fragments").
 *
 * One piece for every screen: the frame draws the links, and a screen only says what it has
 * (`useSkipTarget`). Inbox and a page of Settings are found from the address; their content is the
 * page's heading.
 */

/** The parts of a conversation or of Home a skip link can go to. */
export type SkipKind = "messages" | "requests" | "composer";

type Target = { focus: () => void };

const targets: Record<SkipKind, Target[]> = {
  messages: [],
  requests: [],
  composer: [],
};
let version = 0;
const listeners = new Set<() => void>();

function changed() {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The target of `kind` drawn last, which is the one on screen (a newer screen opens over an older). */
function current(kind: SkipKind): Target | undefined {
  return targets[kind].at(-1);
}

/** Return from a keyboard action that removes its banner. Read-only chats have no editor. */
export function focusConversation() {
  (current("composer") ?? current("messages"))?.focus();
}

/**
 * Offer a skip link to this part of the screen while `enabled`. `focus` moves the focus there; it is
 * read when the link is pressed, so it may change between renders.
 */
export function useSkipTarget(
  kind: SkipKind,
  enabled: boolean,
  focus: () => void,
) {
  const latest = useRef(focus);
  latest.current = focus;
  useEffect(() => {
    if (!enabled) return;
    const target: Target = { focus: () => latest.current() };
    targets[kind].push(target);
    changed();
    return () => {
      const list = targets[kind];
      const at = list.indexOf(target);
      if (at >= 0) list.splice(at, 1);
      changed();
    };
  }, [kind, enabled]);
}

type Link = { key: string; label: string; go: () => void };

/**
 * A page's heading takes the focus as the design's `focusTitle` does: made focusable by script only,
 * so it is never a Tab stop of its own.
 */
function focusHeading() {
  const heading = document.querySelector<HTMLElement>(".shell-main h1");
  if (!heading) return;
  if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

function linksFor(place: "inbox" | "settings" | "app"): Link[] {
  if (place === "inbox")
    return [{ key: "content", label: "Skip to inbox", go: focusHeading }];
  if (place === "settings")
    return [{ key: "content", label: "Skip to settings", go: focusHeading }];
  const messages = current("messages");
  const requests = current("requests");
  const composer = current("composer");
  const links: Link[] = [];
  if (messages)
    links.push({
      key: "messages",
      label: "Skip to messages",
      go: messages.focus,
    });
  if (messages && requests)
    links.push({
      key: "requests",
      label: "Skip to requests",
      go: requests.focus,
    });
  if (composer)
    links.push({
      key: "composer",
      label: "Skip to composer",
      go: composer.focus,
    });
  return links;
}

/** Drawn first in the frame, before the rails, so the first Tab on any screen reaches it. */
export function SkipLinks({ settings }: { settings: boolean }) {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
  const inbox = useRouterState({
    select: (state) =>
      state.location.pathname === "/inbox" ||
      state.location.pathname.startsWith("/inbox/"),
  });
  const links = linksFor(inbox ? "inbox" : settings ? "settings" : "app");
  if (links.length === 0) return null;
  return (
    <nav aria-label="Skip links" className="shell-skips">
      {links.map((link) => (
        <a
          className="shell-skip text-body"
          data-skip={link.key}
          href={`#${link.key}`}
          key={link.key}
          onClick={(event: MouseEvent<HTMLAnchorElement>) => {
            // The focus moves; the address keeps no fragment, so Back is not one step longer.
            event.preventDefault();
            link.go();
          }}
        >
          {link.label}
        </a>
      ))}
    </nav>
  );
}
