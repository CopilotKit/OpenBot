import { useSyncExternalStore } from "react";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { needsYouIsOpen } from "@/lib/needs-you-panel";

/**
 * What is open in the panel (`ItemDialog`), and where. Something a Bot found (`item`), opened from
 * anywhere it is listed (`PlaceLink`); or something a Bot is stopped on (`wait`: a question, an
 * approval, a hand-off that ran out of tries), opened from its row in the Needs you sheet. Every row
 * in the sheet opens the same panel (Guido, 2026-12-21). From the sheet it opens beside it, and the
 * sheet stays open so the person can go down the list; from anywhere else, as a dialog over the
 * screen.
 */
export type Opened =
  | { kind: "item"; itemId: string; besideSheet: boolean }
  | { kind: "wait"; entry: TaskListEntry; besideSheet: boolean }
  | null;

let opened: Opened = null;
const listeners = new Set<() => void>();

const keyOf = (value: Opened) =>
  value === null
    ? null
    : value.kind === "item"
      ? `item:${value.itemId}`
      : value.entry.id;

function set(next: Opened) {
  if (keyOf(opened) === keyOf(next)) return;
  opened = next;
  for (const listener of listeners) listener();
}

export function openItemDialog(itemId: string | null) {
  set(itemId ? { kind: "item", itemId, besideSheet: needsYouIsOpen() } : null);
}

/** Something a Bot is stopped on, opened from its row. */
export function openWaitDialog(entry: TaskListEntry) {
  set({ kind: "wait", entry, besideSheet: needsYouIsOpen() });
}

/**
 * The sheet closed, however it closed (its ✕, Esc, a link that went somewhere, a new page): what is
 * open beside it goes with it, and never comes back the next time the sheet opens.
 */
export function closeItemBesideSheet() {
  if (opened?.besideSheet) set(null);
}

export function useItemDialog(): Opened {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => opened,
    () => null,
  );
}
