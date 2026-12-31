import { useSyncExternalStore } from "react";

/**
 * What `<html>` says about how the page is drawn:
 * - `dark`: `.dark`, the theme provider's.
 * - `redesign`: the new design is on in OpenBot's own look: `data-redesign` (RedesignRoot's) and no
 *   `data-skin` (a skin keeps its own look), the same rule app/src/redesign.css applies under.
 *
 * Read off the page itself, so whatever reads them needs nothing round it: an orb in a menu, a
 * portal or a test reads the same as one in the sidebar. One observer watches `<html>` for every
 * reader, and a reader re-renders only when a mark changes, so a drawing changes in place: its
 * element stays, and so does whatever runs on it (a breathing orb, its state's rim).
 */
export type PageMarks = { dark: boolean; redesign: boolean };

const listeners = new Set<() => void>();
let observer: MutationObserver | undefined;

function read(): string {
  const root = document.documentElement;
  const dark = root.classList.contains("dark") ? "dark" : "light";
  const redesign =
    root.hasAttribute("data-redesign") && !root.hasAttribute("data-skin")
      ? "redesign"
      : "today";
  return `${dark} ${redesign}`;
}

function subscribe(changed: () => void) {
  listeners.add(changed);
  if (!observer) {
    let last = read();
    observer = new MutationObserver(() => {
      const now = read();
      if (now === last) return;
      last = now;
      for (const listener of listeners) listener();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-redesign", "data-skin"],
    });
  }
  return () => {
    listeners.delete(changed);
    if (listeners.size === 0) {
      observer?.disconnect();
      observer = undefined;
    }
  };
}

/** Light and today's design where there is no page (a server render). */
const serverSnapshot = () => "light today";

/** The page's marks, live. */
export function usePageMarks(): PageMarks {
  const marks = useSyncExternalStore(subscribe, read, serverSnapshot);
  return {
    dark: marks.startsWith("dark"),
    redesign: marks.endsWith("redesign"),
  };
}
