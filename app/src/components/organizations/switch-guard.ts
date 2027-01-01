import { useEffect, useSyncExternalStore } from "react";
import { keptDraftsHoldFiles } from "@/components/channels/composer/saved-draft";

/**
 * THE ORGANIZATION SWITCH WAITS FOR UNSENT FILES AND A LIVE CALL.
 *
 * A switch takes the person home and draws every screen again for the other organization. The
 * words of every draft are kept for the way back (saved-draft.ts), but files still on a message box
 * and a voice call belong to the organization being left. So, as the design's switch does
 * (`switchTo`), a switch is refused while any box holds files (an open one, or a draft kept for
 * another conversation or for Home), and then while a call is live, and the person is told what to
 * do first. Nothing of theirs is touched: the draft, its files and the call stay as they were, and
 * the same switch goes through once the files are sent or removed and the call has ended.
 *
 * Every deliberate switch asks here (`useSwitchOrganization`): the account menu's organizations, the
 * Invitations page's Open organization, New organization, the moved-elsewhere banner and the
 * setup's way out. So does every link that switches (lib/organizations/link-organization.ts): one
 * that names its organization, a conversation's or a Bot's found in another, a notification's, in
 * the open app (`SwitchByLinkGuard`) or a new tab (`SwitchHeldPage`).
 */

/** The one pop-up note a switch that did not happen says itself in, wherever it was asked for. */
export const SWITCH_TOAST = "organization-switch-unfinished";

/** What the person is told, in the design's words. */
export const SWITCH_REFUSED = {
  files: "Send or remove your attached files before switching organizations.",
  call: "End your call before switching organizations.",
} as const;

const openBoxesWithFiles = new Set<symbol>();
const liveCalls = new Set<symbol>();
let version = 0;
const listeners = new Set<() => void>();

function changed() {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function useMark(set: Set<symbol>, on: boolean) {
  useEffect(() => {
    if (!on) return;
    const mark = Symbol();
    set.add(mark);
    changed();
    return () => {
      set.delete(mark);
      changed();
    };
  }, [set, on]);
}

/** A message box says it holds files, uploading or uploaded, while `holding`. */
export function useFilesOnBox(holding: boolean) {
  useMark(openBoxesWithFiles, holding);
}

/** A voice call says it is live, connecting or connected, while `live`. */
export function useLiveCall(live: boolean) {
  useMark(liveCalls, live);
}

/** Why a switch can't happen now, in the design's words, or undefined when it can. */
export function switchRefusal(): string | undefined {
  if (openBoxesWithFiles.size > 0 || keptDraftsHoldFiles())
    return SWITCH_REFUSED.files;
  if (liveCalls.size > 0) return SWITCH_REFUSED.call;
  return undefined;
}

/**
 * Whether a call is live. Settings, where the switch is made in the new design, is a page of its own
 * and opening it ends the call, so the account menu asks this before it goes there
 * (redesign-shell/bot-rail/rail-footer.tsx): during a call it says the rule's words in place.
 */
export function callIsLive(): boolean {
  return liveCalls.size > 0;
}

/** The refusal, drawn again whenever a box's files or a call change. */
export function useSwitchRefusal(): string | undefined {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
  return switchRefusal();
}
