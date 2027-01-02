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
 * setup's way out.
 */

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

// Leaving a conversation tears down its call and can interrupt a file still being staged.
// Check these before the rail navigates. Stored drafts can wait for a specific choice.
function departureRefusal(): string | undefined {
  if (openBoxesWithFiles.size > 0) return SWITCH_REFUSED.files;
  if (liveCalls.size > 0) return SWITCH_REFUSED.call;
  return undefined;
}

export function useSwitchDepartureRefusal() {
  return useSyncExternalStore(subscribe, departureRefusal, () => undefined);
}

/** Why a switch can't happen now, in the design's words, or undefined when it can. */
export function switchRefusal(): string | undefined {
  if (openBoxesWithFiles.size > 0 || keptDraftsHoldFiles())
    return SWITCH_REFUSED.files;
  return departureRefusal();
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
