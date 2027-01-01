import { useSyncExternalStore } from "react";
import type { PlanPanelOpeners } from "@/components/planning/openers";

/*
 * The plan panel's openers, while the new design's frame is drawn (search-menu-bridge.tsx). Kept
 * apart from the openers themselves, so the search menu reads them without loading the side panel,
 * which loads the menu.
 */

let current: PlanPanelOpeners | null = null;
const listeners = new Set<() => void>();

function changed() {
  for (const listener of listeners) listener();
}

/** Offers the openers; the returned function takes them back. */
export function offerPlanOpeners(openers: PlanPanelOpeners): () => void {
  current = openers;
  changed();
  return () => {
    if (current !== openers) return;
    current = null;
    changed();
  };
}

/** The plan panel's openers, or null where no frame draws the panel. */
export function usePlanOpeners(): PlanPanelOpeners | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => null,
  );
}
