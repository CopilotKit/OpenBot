import { localStore } from "@openbot/shared/browser-storage";
import type { ModelPickerChoice } from "@openbot/shared/user-preferences";
import { useCallback, useSyncExternalStore } from "react";
import { useRedesignDrawn } from "@/lib/redesign-drawn";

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
 * Unless the person chose otherwise: Auto in the new design, Simplified in today's
 * (`defaultPickerMode`). Turning Auto off goes back to the way last used, Simplified where none was.
 *
 * WHERE IT IS KEPT. On the person's account, so it follows them to every device and outlives
 * whatever a browser or a webview forgets (`PickerModeAccountSync`, which saves each choice made
 * here and draws the account's over this one). This browser's storage holds a copy, so the picker
 * opens on the right mode before the account has answered, and is all there is against a server
 * from before the account kept it.
 */
export const MANUAL_MODES = ["all", "simplified"] as const;
export type ManualMode = (typeof MANUAL_MODES)[number];
export type PickerMode = "auto" | ManualMode;

/** Where this browser keeps its copy of the mode. */
export const PICKER_MODE_STORAGE_KEY = "openbot-model-picker-mode";
/** Where it keeps the way last used with Auto off, to go back to when Auto is turned off. */
export const PICKER_MANUAL_STORAGE_KEY = "openbot-model-picker-manual";

/** The mode a stored value names, Simplified for anything else, a missing value included. */
export function readPickerMode(stored: string | null): PickerMode {
  return stored === "auto" || stored === "all" ? stored : "simplified";
}

/**
 * The mode for a person who never chose one: Auto in the new design, where the picker starts on
 * OpenBot's pick (the prototype's `preferences()`, whose `mode` is Auto unless the Bot has a model
 * of its own), Simplified in today's. A default, not a choice: it is never kept, here or on the
 * account, so a person who chose keeps their choice in either design.
 */
export function defaultPickerMode(redesignDrawn: boolean): PickerMode {
  return redesignDrawn ? "auto" : "simplified";
}

const listeners = new Set<() => void>();
/** Told of each choice the person makes here, and only those: not one drawn from the account. */
const choiceListeners = new Set<(choice: ModelPickerChoice) => void>();
/** The modes chosen in this page, for when storage refuses to keep them. */
let chosen: PickerMode | null = null;
let chosenManual: ManualMode | null = null;

/**
 * The mode this browser holds, or null where it holds none: nothing chosen, or storage that refuses
 * (a private window, blocked site data). Null reads as the default (`defaultPickerMode`).
 */
function stored(): PickerMode | null {
  if (chosen) return chosen;
  try {
    const value = localStore().getItem(PICKER_MODE_STORAGE_KEY);
    return value === null ? null : readPickerMode(value);
  } catch {
    return null;
  }
}

/** The way to choose last used with Auto off: Simplified where none was. */
export function lastManualMode(): ManualMode {
  if (chosenManual) return chosenManual;
  try {
    const mode = readPickerMode(
      localStore().getItem(PICKER_MANUAL_STORAGE_KEY),
    );
    return mode === "auto" ? "simplified" : mode;
  } catch {
    return "simplified";
  }
}

/**
 * The choice this browser holds, or null where it holds none: nothing chosen here, or storage
 * that refuses to say. A default is not a choice, so it is never put on the account as one.
 */
export function storedPickerChoice(): ModelPickerChoice | null {
  const mode = stored();
  return mode === null ? null : { mode, manualMode: lastManualMode() };
}

/** Keep `mode` (and, with Auto off, it as the way last used), and redraw every picker. */
function remember(mode: PickerMode, manualMode: ManualMode) {
  try {
    localStore().setItem(PICKER_MODE_STORAGE_KEY, mode);
    localStore().setItem(PICKER_MANUAL_STORAGE_KEY, manualMode);
    chosen = null;
    chosenManual = null;
  } catch {
    // Not remembered past this page, but changed for as long as it stays open.
    chosen = mode;
    chosenManual = manualMode;
  }
  for (const listener of listeners) listener();
}

/** Draw the choice the account keeps, over this browser's. Not a choice of the person's here. */
export function applyPickerChoice(choice: ModelPickerChoice) {
  if (stored() === choice.mode && lastManualMode() === choice.manualMode)
    return;
  remember(choice.mode, choice.manualMode);
}

/** Be told of each choice the person makes on this page, to keep it on their account. */
export function onPickerModeChosen(
  listener: (choice: ModelPickerChoice) => void,
): () => void {
  choiceListeners.add(listener);
  return () => choiceListeners.delete(listener);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The picker's mode, and a way to change it that every picker on the page sees at once: the home
 * page's, a conversation's and a Bot's default model all switch together. With nothing chosen, the
 * design's default (`defaultPickerMode`), which follows the design as it is drawn.
 */
export function usePickerMode(): [PickerMode, (mode: PickerMode) => void] {
  const redesignDrawn = useRedesignDrawn();
  const mode =
    useSyncExternalStore<PickerMode | null>(subscribe, stored, () => null) ??
    defaultPickerMode(redesignDrawn);
  const change = useCallback((next: PickerMode) => {
    const manualMode = next === "auto" ? lastManualMode() : next;
    remember(next, manualMode);
    for (const listener of choiceListeners)
      listener({ mode: next, manualMode });
  }, []);
  return [mode, change];
}
