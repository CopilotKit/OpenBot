import { localStore } from "@openbot/shared/browser-storage";
import { useSyncExternalStore } from "react";
import { signedInPersonId } from "@/lib/auth/signed-in-person";
import { currentOrganizationId } from "@/lib/organizations/current";

/**
 * What the decision dock keeps in this browser for the person: the request each conversation had
 * selected, and the requests they saved for Later. (A reply begun to a request is kept as a draft of
 * its own, under the request and its version: `replyDraftKey`.)
 *
 * ALL OF IT IS THE PERSON'S, IN ONE ORGANIZATION, and never written until both are known, so nobody
 * else signed in here reads it.
 *
 * LATER IS KEPT HERE UNTIL THE SERVER KEEPS IT. A request saved for Later stays saved for that
 * version only, so one the Bot changes comes back out of Later, as Linear's snooze ends on a change.
 */

const SELECTED = "openbot:dock-selected:";
const LATER = "openbot:dock-later:";
/** How many Later marks are kept; the oldest go first. */
const LATER_KEPT = 200;

function personal(prefix: string, name: string): string | undefined {
  const organization = currentOrganizationId();
  const person = signedInPersonId();
  if (!organization || !person) return undefined;
  return `${prefix}${encodeURIComponent(organization)}:${encodeURIComponent(person)}:${encodeURIComponent(name)}`;
}

const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key?.startsWith("openbot:dock-")) changed();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
};

function read(key: string | undefined): string | null {
  if (!key) return null;
  try {
    return localStore().getItem(key);
  } catch {
    return null;
  }
}

function write(key: string | undefined, value: string | null) {
  if (!key) return;
  try {
    if (value === null) localStore().removeItem(key);
    else localStore().setItem(key, value);
  } catch {
    /* Storage full or turned off: kept as long as the page is. */
  }
  changed();
}

/** The request `conversationId` had selected the last time it was open here. */
export function rememberedSelection(conversationId: string): string | null {
  return read(personal(SELECTED, conversationId));
}

export function rememberSelection(conversationId: string, id: string | null) {
  const key = personal(SELECTED, conversationId);
  if (read(key) === (id ?? null)) return;
  write(key, id);
}

/** A request's version, as Later and a reply are kept by. */
export const versioned = (id: string, version: string) => `${id}@${version}`;

const laterKey = () => personal(LATER, "requests");

function laterMarks(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const marks: unknown = JSON.parse(raw);
    return Array.isArray(marks)
      ? marks.filter((mark): mark is string => typeof mark === "string")
      : [];
  } catch {
    return [];
  }
}

/** Save this version of a request for Later, or bring it back. */
export function setLater(id: string, version: string, later: boolean) {
  const mark = versioned(id, version);
  const marks = laterMarks(read(laterKey())).filter((one) => one !== mark);
  if (later) marks.push(mark);
  write(laterKey(), JSON.stringify(marks.slice(-LATER_KEPT)));
}

let lastRaw: string | null = null;
let lastSet: ReadonlySet<string> = new Set();

/** The versions of requests saved for Later; read again whenever one changes, here or in another tab. */
export function useLaterMarks(): ReadonlySet<string> {
  const raw = useSyncExternalStore(
    subscribe,
    () => read(laterKey()),
    () => null,
  );
  if (raw !== lastRaw) {
    lastRaw = raw;
    lastSet = new Set(laterMarks(raw));
  }
  return lastSet;
}
