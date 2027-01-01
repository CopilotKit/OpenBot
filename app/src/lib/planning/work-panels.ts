import { localStore } from "@openbot/shared/browser-storage";
import { useCallback, useSyncExternalStore } from "react";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { botTaskGroups } from "./bot-tasks";
import type { PlanRecord } from "./records";

/*
 * A BOT'S WORK PANELS: three summaries beside its main chat, Tasks, Routines and Goals (the design's
 * `#floatPlans`). They start hidden. Show work panels in the chat's head shows them, for every Bot,
 * and this browser remembers the choice, as it remembers the Conversations view
 * (lib/settings/conversation-view.ts). Every number they show is the server's: the person's Tasks
 * list, routines and goals, the same reads the plan panel and the Inbox make.
 */

/** Where this browser remembers whether the work panels show. Only this browser, not the account. */
export const WORK_PANELS_STORAGE_KEY = "openbot-work-panels";

/** Shown only for the exact stored `shown`: anything else, a missing value included, is hidden. */
export function readWorkPanelsShown(stored: string | null): boolean {
  return stored === "shown";
}

const listeners = new Set<() => void>();
/** The choice made in this page, for when storage refuses to keep it. */
let chosen: boolean | null = null;

function stored(): boolean {
  if (chosen !== null) return chosen;
  try {
    return readWorkPanelsShown(localStore().getItem(WORK_PANELS_STORAGE_KEY));
  } catch {
    // Storage refused (a private window, blocked site data): hidden, as they start.
    return false;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether the work panels show, and a way to change it that every reader sees at once. */
export function useWorkPanelsShown(): [boolean, (shown: boolean) => void] {
  const shown = useSyncExternalStore(subscribe, stored, () => false);
  const change = useCallback((next: boolean) => {
    try {
      localStore().setItem(WORK_PANELS_STORAGE_KEY, next ? "shown" : "hidden");
      chosen = null;
    } catch {
      // Not remembered past this page, but changed for as long as it stays open.
      chosen = next;
    }
    for (const listener of listeners) listener();
  }, []);
  return [shown, change];
}

/** How many rows each summary shows before "View all": three tasks, three routines, two goals. */
export const TILE_ROWS = { tasks: 3, routines: 3, goals: 2 } as const;

/**
 * The Tasks summary's entries: what the Bot holds that waits on the person, then what it is working
 * on, in the server's order. Nothing done.
 */
export function tileTasks(
  entries: readonly TaskListEntry[],
  botId: string,
): TaskListEntry[] {
  const { review, progress } = botTaskGroups(entries, botId);
  return [...review, ...progress];
}

/**
 * A routine's one fact, short enough for a summary's row, as the design shortens it: "Every day at
 * 9:00 AM" is "Daily · 9:00 AM", "Every Monday at 9:00 AM" is "Mondays · 9:00 AM", "Weekdays at
 * 8:30 AM" is "Weekdays · 8:30 AM". Any other fact ("Running now", "Paused") is said as it is.
 */
export function compactFact(fact: string): string {
  return fact
    .replace(/^Every day /, "Daily ")
    .replace(
      // A day's name only ("Every Monday", "Every weekday"), never a count ("Every 4 hours").
      /^Every (\w*day) /i,
      (_, day: string) => `${day[0]?.toUpperCase() ?? ""}${day.slice(1)}s `,
    )
    .replace(" at ", " · ");
}

/**
 * A goal's progress as the Goals summary says it beside its title: "4,400 / 5,000", "14.2% / 16%".
 */
export function goalTally(
  measure: { current: number; target: number; unit: string | null },
  locale?: string,
): string {
  const number = (value: number) => value.toLocaleString(locale);
  const unit = measure.unit === "%" ? "%" : "";
  return `${number(measure.current)}${unit} / ${number(measure.target)}${unit}`;
}

/** The Routines summary's rows: the Bot's routines (a goal's schedules are the goal's, not here). */
export function tileRoutines(records: readonly PlanRecord[]): PlanRecord[] {
  return records.filter((record) => record.kind === "routine");
}

/** The Goals summary's rows. */
export function tileGoals(records: readonly PlanRecord[]): PlanRecord[] {
  return records.filter((record) => record.kind === "goal");
}
