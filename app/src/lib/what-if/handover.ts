import { sessionStore } from "@openbot/shared/browser-storage";
import type { WhatIfAction, WhatIfLabels } from "@openbot/shared/what-if";

/**
 * "Try a change" hands an action from an Audit row's "Why did this happen?" to the what-if page.
 *
 * NOT IN THE ADDRESS. The action is JSON with free text in it (a command a Bot ran, a file's path),
 * any length, and an address keeps it in the browser's history and in every server log a reload
 * passes through, and grows past what a proxy carries. The action waits in this tab's sessionStorage
 * and the address carries only a short handle (`?from=`). A tab opened from the link gets a copy of
 * the storage, so a link opened in a new tab works too.
 *
 * EVERY LINK KEEPS ITS OWN. The tab keeps the latest hand-overs, each under its own handle, newest
 * first. It once kept one: each "Why?" handed its row's action over as it loaded, so Why? on a
 * second row took the first row's place, and the first row's Try a change then opened a blank page
 * (reported on 1.2.12). A link names one action, and that action stays here while the link can be
 * followed.
 */

export const HANDOVER_KEY = "openbot-what-if-handover";

/** How many hand-overs the tab keeps. Each "Why?" opened is one. */
export const HANDOVERS_KEPT = 20;

type Kept = { handle: string; action: string; labels?: WhatIfLabels };

/**
 * The hand-overs this tab keeps, newest first. A tab from before kept one, as a single object rather
 * than a list, and it is read the same.
 */
function keptHandovers(storage: Storage | null): Kept[] {
  let raw: unknown;
  try {
    raw = JSON.parse(storage?.getItem(HANDOVER_KEY) ?? "null");
  } catch {
    return [];
  }
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.filter(
    (one): one is Kept =>
      typeof one === "object" &&
      one !== null &&
      typeof (one as Kept).handle === "string" &&
      typeof (one as Kept).action === "string",
  );
}

function keptUnder(handle: string | undefined): Kept | undefined {
  if (!handle) return undefined;
  return keptHandovers(handoverDeps.storage()).find(
    (one) => one.handle === handle,
  );
}

/** What the page does, kept here so a test can stand in for the browser. */
export const handoverDeps = {
  storage: (): Storage | null => {
    try {
      return sessionStore();
    } catch {
      return null;
    }
  },
  /** Twelve random hex digits. */
  random: (): string => {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
  },
};

/**
 * Keeps `action` for the what-if page and answers the search to link there with: the handle, or,
 * where this tab keeps nothing, the action itself in the address as it always went.
 */
export function handOver(
  action: WhatIfAction,
  /**
   * The names the explanation gave the action's Bot and person, so the page names them at once: it
   * no longer holds every Bot and person to look them up in.
   */
  labels?: WhatIfLabels,
): {
  from?: string;
  action?: string;
} {
  const json = JSON.stringify(action);
  const storage = handoverDeps.storage();
  if (storage) {
    /*
     * Never JSON. The router reads every search value as JSON, so a bare hex handle that happened to
     * be all digits (about one in 280) or digits around an `e` came back a number, and the link
     * wrote it quoted. A leading letter keeps every handle the text it is, written as it is.
     */
    const handle = `w${handoverDeps.random()}`;
    const fresh: Kept = { handle, action: json, ...(labels ? { labels } : {}) };
    const earlier = keptHandovers(storage)
      .filter((one) => one.handle !== handle)
      .slice(0, HANDOVERS_KEPT - 1);
    // With the earlier ones where there is room, and alone where there isn't.
    for (const kept of [[fresh, ...earlier], [fresh]])
      try {
        storage.setItem(HANDOVER_KEY, JSON.stringify(kept));
        return { from: handle };
      } catch {
        // Full or refused: try with less, then the address carries it instead.
      }
  }
  return { action: json };
}

/**
 * The names handed over with the action under `handle`, or undefined: none kept by this tab, or an
 * action handed over before names were kept with it.
 */
export function handedOverLabels(
  handle: string | undefined,
): WhatIfLabels | undefined {
  const kept = keptUnder(handle)?.labels as unknown;
  if (typeof kept !== "object" || kept === null) return undefined;
  const labels: WhatIfLabels = {};
  for (const key of ["bot", "person", "group", "app"] as const) {
    const value = (kept as Record<string, unknown>)[key];
    if (typeof value === "string") labels[key] = value;
  }
  return labels;
}

/** The action handed over under `handle`, as JSON, or undefined when this tab has none by it. */
export function handedOver(handle: string | undefined): string | undefined {
  return keptUnder(handle)?.action;
}
