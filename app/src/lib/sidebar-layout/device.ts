import { localStore } from "@openbot/shared/browser-storage";
import { useCallback, useSyncExternalStore } from "react";
import { useCurrentOrganizationId } from "@/lib/organizations/current";

/**
 * WHAT THIS DEVICE REMEMBERS OF THE SIDEBAR, AND NOTHING ELSE: whether Bot names are shown, which
 * driver filter each list uses, which sections are folded, which requests were dismissed from
 * review. Looks on this device, not the person's record: the order, groups, pins and archive are
 * theirs everywhere (`queries.ts`). Kept per organization, in this browser.
 */

const listeners = new Set<() => void>();
const prefix = (organization: string | undefined) =>
  `openbot-sidebar:${organization ?? "none"}:`;

function read(full: string): string | null {
  try {
    return localStore().getItem(full);
  } catch {
    return null;
  }
}

function subscribe(changed: () => void) {
  listeners.add(changed);
  const storage = (event: StorageEvent) => {
    if (event.key?.startsWith("openbot-sidebar:")) changed();
  };
  window.addEventListener("storage", storage);
  return () => {
    listeners.delete(changed);
    window.removeEventListener("storage", storage);
  };
}

/** Write a remembered value, and tell every reader on this page. */
export function rememberOnDevice(
  organization: string | undefined,
  key: string,
  value: unknown,
): void {
  try {
    localStore().setItem(prefix(organization) + key, JSON.stringify(value));
  } catch {
    // Not remembered past this page.
  }
  for (const changed of listeners) changed();
}

/**
 * A value this device remembers, read through `parse` so a stored value of the wrong shape is
 * `initial`. Every component reading the same key sees the same value.
 */
export function useDevicePreference<T>(
  key: string,
  initial: T,
  parse: (stored: unknown) => T | undefined,
): [T, (value: T) => void] {
  const organization = useCurrentOrganizationId();
  const full = prefix(organization) + key;
  const raw = useSyncExternalStore(
    subscribe,
    () => read(full),
    () => null,
  );
  let value = initial;
  if (raw !== null) {
    try {
      value = parse(JSON.parse(raw)) ?? initial;
    } catch {
      value = initial;
    }
  }
  const set = useCallback(
    (next: T) => rememberOnDevice(organization, key, next),
    [organization, key],
  );
  return [value, set];
}
