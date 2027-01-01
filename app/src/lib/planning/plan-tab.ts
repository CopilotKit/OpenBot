import { useSyncExternalStore } from "react";

/*
 * WHICH TAB A BOT'S PLAN PANEL SHOWS, AND WHETHER ITS DONE TASKS ARE UNFOLDED, per Bot, for as long as
 * the page is open. Kept outside the panel, so a panel drawn again (Back from a routine's page, the
 * conversation's heading opening another tab) opens where the person left it, as the design's work
 * panel remembers its tab and its Done fold per Bot.
 */

export type PlanTab = "tasks" | "routines" | "goals";

export const PLAN_TABS: readonly { tab: PlanTab; label: string }[] = [
  { tab: "tasks", label: "Tasks" },
  { tab: "routines", label: "Routines" },
  { tab: "goals", label: "Goals" },
];

const tabs = new Map<string, PlanTab>();
const doneOpen = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

const changed = () => {
  version += 1;
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Show this tab of the Bot's panel. */
export function setPlanTab(botId: string, tab: PlanTab): void {
  if (tabs.get(botId) === tab) return;
  tabs.set(botId, tab);
  changed();
}

/** Unfold or fold the Bot's Done tasks. */
export function setDoneOpen(botId: string, open: boolean): void {
  if (doneOpen.has(botId) === open) return;
  if (open) doneOpen.add(botId);
  else doneOpen.delete(botId);
  changed();
}

/**
 * A row the Bot's Tasks tab should bring forward when it draws, as a press on a task in the work
 * panels asks (the design's "open the scoped list, focus the matching row and expand its pending
 * input"): the entry's id, taken by the row once it has done so.
 */
const rowAsked = new Map<string, string>();

export function askForPlanRow(botId: string, entryId: string): void {
  rowAsked.set(botId, entryId);
  changed();
}

/** Whether this row was asked for; asking again after it is taken does nothing. */
export function takePlanRow(botId: string, entryId: string): boolean {
  if (rowAsked.get(botId) !== entryId) return false;
  rowAsked.delete(botId);
  return true;
}

/** The entry the Bot's Tasks tab was asked to bring forward, if any. */
export function usePlanRowAsked(botId: string): string | null {
  useSyncExternalStore(subscribe, () => version);
  return rowAsked.get(botId) ?? null;
}

/** The tab the Bot's panel shows, Tasks until another is chosen, and whether Done is unfolded. */
export function usePlanTab(botId: string): { tab: PlanTab; doneOpen: boolean } {
  useSyncExternalStore(subscribe, () => version);
  return { tab: tabs.get(botId) ?? "tasks", doneOpen: doneOpen.has(botId) };
}
