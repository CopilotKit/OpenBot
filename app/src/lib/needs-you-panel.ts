import { useSyncExternalStore } from "react";

/**
 * Whether the Needs you panel is open: one answer for the whole window, so the sidebar's row that
 * opens it and the frame that draws it over the page agree, whatever page is open. The panel closes
 * itself when the page changes (`NeedsYouPanel`).
 */
let open = false;
const listeners = new Set<() => void>();

export function setNeedsYouOpen(next: boolean) {
  if (open === next) return;
  open = next;
  for (const listener of listeners) listener();
}

/** Whether the sheet is open now, for code outside React (`openItemDialog`). */
export function needsYouIsOpen(): boolean {
  return open;
}

export function toggleNeedsYou() {
  setNeedsYouOpen(!open);
}

export function useNeedsYouOpen(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => open,
    () => false,
  );
}
