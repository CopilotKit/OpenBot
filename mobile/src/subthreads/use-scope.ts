import { useSyncExternalStore } from "react";

/**
 * The Bot the Subthreads tab shows, chosen from its title (./scope.ts has the rules) or from a Bot's Subthreads button
 * in the Bots tab: kept while the app is open, as the design's list remembers the Bot it was showing, and set back to
 * All Bots when the person or the organization they work in changes (app/(tabs)/(conversations)/index.tsx).
 */
let shown: string | null = null;
/** Whose choice it is: the person and organization it was made under, once the Subthreads tab knows them. */
let owner: string | null = null;
const listeners = new Set<() => void>();

/** Show one Bot's subthreads (its id), or every Bot's (null). */
export function showSubthreadsFrom(botId: string | null) {
  if (shown === botId) return;
  shown = botId;
  for (const listener of [...listeners]) listener();
}

/** The Bot shown now, or null for All Bots. */
export function subthreadScope(): string | null {
  return shown;
}

/**
 * The Subthreads tab says who is signed in and where (`who`, once both are known). A choice made under someone else,
 * or another organization, goes back to All Bots; a choice made before the tab knew (a Bot's Subthreads button or an
 * old link, opened before the tab) stays, as it was made by the person now signed in.
 */
export function scopeBelongsTo(who: string) {
  if (owner !== null && owner !== who) showSubthreadsFrom(null);
  owner = who;
}

/**
 * A Bot's subthreads, as the design opens them from the Bots tab: the Subthreads tab, showing that Bot (`go` opens
 * the tab, at "/"). The same from the old address, bot-subthreads, so links already sent still land there.
 */
export function openBotSubthreads(botId: string, go: (href: "/") => void) {
  showSubthreadsFrom(botId);
  go("/");
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The Bot the Subthreads tab shows, or null for All Bots. */
export function useSubthreadScope(): string | null {
  return useSyncExternalStore(subscribe, subthreadScope, subthreadScope);
}
