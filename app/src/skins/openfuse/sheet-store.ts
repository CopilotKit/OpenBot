import { useSyncExternalStore } from "react";
import type { FuseSheetKind } from "./context";

/*
 * Which of OpenFuse's sheets is open in the new design's frame. There the skin's header and the page
 * are siblings, not parent and child, so a screen asks the header to open a sheet through this small
 * store rather than through the context today's frame provides.
 */

let open: FuseSheetKind | null = null;
const listeners = new Set<() => void>();

export function setFuseSheet(sheet: FuseSheetKind | null) {
  if (open === sheet) return;
  open = sheet;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFuseSheet(): FuseSheetKind | null {
  return useSyncExternalStore(
    subscribe,
    () => open,
    () => null,
  );
}
