import { useSyncExternalStore } from "react";
import { queryClient } from "@/query-client";
import {
  type DesktopAppUpdateCheck,
  desktopKeys,
  invokeDesktop,
} from "./queries";

type UpdateDialogState = {
  open: boolean;
  checking: boolean;
  checked: DesktopAppUpdateCheck | null;
  checkError: string | null;
  installing: boolean;
  installError: string | null;
};
const listeners = new Set<() => void>();
const INITIAL: UpdateDialogState = {
  open: false,
  checking: false,
  checked: null,
  checkError: null,
  installing: false,
  installError: null,
};
let state = INITIAL;
function change(next: Partial<UpdateDialogState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}
function reason(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
export function useUpdateDialog() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => INITIAL,
  );
}
export function showUpdateDialog() {
  change({ open: true });
}
export function closeUpdateDialog() {
  change({ open: false });
}
/** A check continues when the dialog closes; all entry points share its result. */
export async function checkForDesktopUpdate() {
  change({ open: true });
  if (state.checking || state.installing) return;
  change({ checking: true, checkError: null, installError: null });
  try {
    change({
      checked: await invokeDesktop<DesktopAppUpdateCheck>("check_update"),
    });
  } catch (error) {
    change({ checkError: reason(error) });
  } finally {
    change({ checking: false });
    await queryClient.invalidateQueries({ queryKey: desktopKeys.appUpdate });
  }
}
/** The shell owns the download; a route change or closed dialog does not cancel it. */
export async function installDesktopUpdate(version: string) {
  if (state.installing) return;
  change({ installing: true, installError: null });
  try {
    await invokeDesktop("install_update", { version });
  } catch (error) {
    change({ installError: reason(error) });
  } finally {
    change({ installing: false });
    await queryClient.invalidateQueries({ queryKey: desktopKeys.appUpdate });
  }
}

/** A successful channel switch invalidates the result from the old channel. */
export function forgetCheckedUpdate() {
  if (!state.installing)
    change({ checked: null, checkError: null, installError: null });
}
