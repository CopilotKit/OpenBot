import { useSyncExternalStore } from "react";

/**
 * The Bot the Subthreads tab shows, chosen from its title (./scope.ts has the rules): kept while the app is open, as
 * the design's list remembers the Bot it was showing, and set back to All Bots when the person or the organization
 * they work in changes (app/(tabs)/(conversations)/index.tsx).
 */
let shown: string | null = null;
const listeners = new Set<() => void>();

/** Show one Bot's subthreads (its id), or every Bot's (null). */
export function showSubthreadsFrom(botId: string | null) {
  if (shown === botId) return;
  shown = botId;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The Bot the Subthreads tab shows, or null for All Bots. */
export function useSubthreadScope(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => shown,
    () => shown,
  );
}
