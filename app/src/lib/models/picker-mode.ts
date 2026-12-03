import { useCallback, useSyncExternalStore } from "react";

/**
 * How the model picker offers models.
 *
 * - `auto`: OpenBot picks. The conversation follows the default model, whatever it becomes, and the
 *   picker collapses to its Auto switch.
 * - With Auto off, one of two ways to choose, in the order the picker lists them:
 *   - `all`: every model and its thinking efforts, as the picker always offered them.
 *   - `simplified`: a slider of five sizes, Extra small to Extra large, on one provider
 *     (lib/models/sizes.ts).
 *
 * Simplified unless this browser chose otherwise. Turning Auto off goes back to the way last used.
 */
export const MANUAL_MODES = ["all", "simplified"] as const;
export type ManualMode = (typeof MANUAL_MODES)[number];
export type PickerMode = "auto" | ManualMode;

/** Where this browser remembers the mode. Only this browser: it is not saved to the account. */
export const PICKER_MODE_STORAGE_KEY = "openbot-model-picker-mode";
/** Where it remembers the way last used with Auto off, to go back to when Auto is turned off. */
export const PICKER_MANUAL_STORAGE_KEY = "openbot-model-picker-manual";

/** The mode a stored value names, Simplified for anything else, a missing value included. */
export function readPickerMode(stored: string | null): PickerMode {
  return stored === "auto" || stored === "all" ? stored : "simplified";
}

const listeners = new Set<() => void>();
/** The modes chosen in this page, for when storage refuses to keep them. */
let chosen: PickerMode | null = null;
let chosenManual: ManualMode | null = null;

function stored(): PickerMode {
  if (chosen) return chosen;
  try {
    return readPickerMode(window.localStorage.getItem(PICKER_MODE_STORAGE_KEY));
  } catch {
    // Storage refused (a private window, blocked site data): the default, every time.
    return "simplified";
  }
}

/** The way to choose last used with Auto off: Simplified where none was. */
export function lastManualMode(): ManualMode {
  if (chosenManual) return chosenManual;
  try {
    const mode = readPickerMode(
      window.localStorage.getItem(PICKER_MANUAL_STORAGE_KEY),
    );
    return mode === "auto" ? "simplified" : mode;
  } catch {
    return "simplified";
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The picker's mode, and a way to change it that every picker on the page sees at once: the home
 * page's, a conversation's and a Bot's default model all switch together.
 */
export function usePickerMode(): [PickerMode, (mode: PickerMode) => void] {
  const mode = useSyncExternalStore<PickerMode>(
    subscribe,
    stored,
    () => "simplified",
  );
  const change = useCallback((next: PickerMode) => {
    try {
      window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, next);
      if (next !== "auto")
        window.localStorage.setItem(PICKER_MANUAL_STORAGE_KEY, next);
      chosen = null;
      chosenManual = null;
    } catch {
      // Not remembered past this page, but changed for as long as it stays open.
      chosen = next;
      if (next !== "auto") chosenManual = next;
    }
    for (const listener of listeners) listener();
  }, []);
  return [mode, change];
}
