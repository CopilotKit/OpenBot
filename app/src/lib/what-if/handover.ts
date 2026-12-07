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
 * One action at a time: the next hand-over takes its place.
 */

export const HANDOVER_KEY = "openbot-what-if-handover";

/** What the page does, kept here so a test can stand in for the browser. */
export const handoverDeps = {
  storage: (): Storage | null => {
    try {
      return window.sessionStorage;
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
    try {
      storage.setItem(
        HANDOVER_KEY,
        JSON.stringify({ handle, action: json, ...(labels ? { labels } : {}) }),
      );
      return { from: handle };
    } catch {
      // Full or refused: the address carries it instead.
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
  if (!handle) return undefined;
  try {
    const kept = JSON.parse(
      handoverDeps.storage()?.getItem(HANDOVER_KEY) ?? "null",
    ) as { handle?: unknown; labels?: unknown } | null;
    if (kept?.handle !== handle || typeof kept.labels !== "object") return;
    const labels: WhatIfLabels = {};
    for (const key of ["bot", "person", "group", "app"] as const) {
      const value = (kept.labels as Record<string, unknown> | null)?.[key];
      if (typeof value === "string") labels[key] = value;
    }
    return labels;
  } catch {
    return undefined;
  }
}

/** The action handed over under `handle`, as JSON, or undefined when this tab has none by it. */
export function handedOver(handle: string | undefined): string | undefined {
  if (!handle) return undefined;
  try {
    const kept = JSON.parse(
      handoverDeps.storage()?.getItem(HANDOVER_KEY) ?? "null",
    ) as {
      handle?: unknown;
      action?: unknown;
    } | null;
    return kept?.handle === handle && typeof kept.action === "string"
      ? kept.action
      : undefined;
  } catch {
    return undefined;
  }
}
