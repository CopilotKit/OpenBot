import { localStore } from "@openbot/shared/browser-storage";

/*
 * What this person did about the license today, in this browser: closed the bar, closed the one that
 * asks to connect a paid plan, closed the one about a card that expires, or asked for more time. Each
 * lasts for the day, by this computer's calendar, and is kept under the person's own id, so another admin on the same computer still sees the bar.
 */

type Did = "closed" | "closed-connect" | "closed-card" | "asked";

const key = (did: Did, userId: string) => `openbot.licence.${did}:${userId}`;

/** Where the browser keeps nothing: what was done, until the page is loaded again. */
const unkept = new Map<string, string>();

/** "2026-12-22", this computer's day. */
function dayOf(now: number): string {
  const at = new Date(now);
  const two = (part: number) => String(part).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

export function didToday(did: Did, userId: string, now: number): boolean {
  try {
    return localStore().getItem(key(did, userId)) === dayOf(now);
  } catch {
    return unkept.get(key(did, userId)) === dayOf(now);
  }
}

export function markToday(did: Did, userId: string, now: number): void {
  try {
    localStore().setItem(key(did, userId), dayOf(now));
  } catch {
    unkept.set(key(did, userId), dayOf(now));
  }
}
