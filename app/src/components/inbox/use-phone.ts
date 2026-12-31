import { PHONE } from "@openbot/tokens/redesign";
import { useSyncExternalStore } from "react";

/**
 * Whether the page is in the phone layout (the design's one `phone` condition), for what CSS can't
 * size: a Bot's orb is drawn at its size in px (28 on a desktop, 22 on a phone).
 */
export function usePhone(): boolean {
  return useSyncExternalStore(subscribe, matches, () => false);
}

function query(): MediaQueryList | null {
  return typeof window !== "undefined" && window.matchMedia
    ? window.matchMedia(PHONE)
    : null;
}

function matches(): boolean {
  return query()?.matches ?? false;
}

function subscribe(change: () => void): () => void {
  const list = query();
  list?.addEventListener("change", change);
  return () => list?.removeEventListener("change", change);
}
