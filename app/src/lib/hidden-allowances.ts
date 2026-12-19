import { localStore } from "@openbot/shared/browser-storage";
import { useCallback, useState } from "react";

/**
 * Which "allowed in this conversation" lines the person hid, kept per grant in this browser.
 *
 * FROM DOGFOODING, 2026-12-02: the lines above the composer piled up, one per action allowed, and
 * stayed for the life of the conversation. The only way to clear one was Turn off, which takes the
 * permission back. Hiding a line keeps the permission: the grant is untouched and only this browser
 * stops drawing its line.
 *
 * Kept by the grant's id, so a later "Allow for this conversation" is a new grant and shows its own
 * line. In `localStorage`, so a reload, another tab and OpenBot Desktop's window keep it too. Storage
 * that can't be read or written (a private window, a full disk) only means the line shows again
 * next time.
 */
const KEY = "openbot:allowance-hidden:";

function isHidden(grantId: string): boolean {
  try {
    return localStore().getItem(KEY + grantId) !== null;
  } catch {
    return false;
  }
}

function keep(grantId: string, hidden: boolean): void {
  try {
    if (hidden) localStore().setItem(KEY + grantId, "1");
    else localStore().removeItem(KEY + grantId);
  } catch {
    // Hidden on screen for now; shown again next time.
  }
}

/**
 * The hidden grants among `grantIds`, a way to hide one, and a way to show some again. What was
 * hidden on screen counts even where storage refused it.
 */
export function useHiddenAllowances(grantIds: readonly string[]): {
  hidden: ReadonlySet<string>;
  hide: (grantId: string) => void;
  show: (grantIds: readonly string[]) => void;
} {
  const [here, setHere] = useState<Map<string, boolean>>(() => new Map());
  const hidden = new Set(grantIds.filter((id) => here.get(id) ?? isHidden(id)));
  const hide = useCallback((grantId: string) => {
    keep(grantId, true);
    setHere((now) => new Map(now).set(grantId, true));
  }, []);
  const show = useCallback((ids: readonly string[]) => {
    for (const id of ids) keep(id, false);
    setHere((now) => {
      const next = new Map(now);
      for (const id of ids) next.set(id, false);
      return next;
    });
  }, []);
  return { hidden, hide, show };
}
