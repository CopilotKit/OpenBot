import { useSyncExternalStore } from "react";
import { toast } from "@/components/ui/toast";
import type { LastCheckIn } from "@/lib/api/generated/model";
import { failureSaid } from "@/lib/load-failure";
import type { RunNowAnswer } from "@/lib/proactive";
import { lookRunning, lookWaitsOnYou } from "@/lib/tasks-list/paused-run";

/**
 * WHAT A LOOK NOW SAID, WITHOUT MOVING THE PAGE: every Look now and Run now (the Chief of Staff's
 * header, its Tasks tab, a Bot's check-in) says its answer in a toast, the app's one place for word
 * about something the person just pressed. A sentence under the button pushed the header down and
 * shifted the whole page (found on the test box, Proactivity 2).
 *
 * - Queued: followed (`follow`, `followLook`) until the look it queued ends, then what it found is
 *   said. Until then the button reads as working.
 * - A look already under way, or one that ran minutes ago (`look`): the server's sentence ("Already
 *   looking, started 1 minute ago."), with Open to watch or read it. One under way is opened at
 *   once (`open`), since that look is the one the person pressed for.
 * - Skipped (nothing it can read, paused): the server's sentence.
 * - Skipped because the person can no longer use the Bot (`unavailable`): which Bot as the title,
 *   and why and who to ask beneath it, never one sentence for every case.
 *
 * FOUND IN DOGFOODING (18 Dec 2026): "Look now: I click that button and it just goes grey, but never
 * does anything." A queued look said nothing: the button greyed for the request, came back as it
 * was, and the look ran in the background where the page never said it started or what it found.
 * ChatGPT's scheduled tasks post each run's result where the person reads it, Cursor's background
 * agents and Claude Code's background tasks show a run under way and say when it finishes; none ends
 * a press in silence.
 */
export function sayLookAnswer(
  answer: RunNowAnswer,
  open: () => void,
  follow?: () => void,
): void {
  if (answer.queued) {
    follow?.();
    return;
  }
  if (!answer.why) return;
  if (answer.unavailable) {
    toast.add({
      title:
        answer.unavailable.reason === "deleted"
          ? `${answer.unavailable.botName} was deleted`
          : `${answer.unavailable.botName} isn't available to you`,
      description: answer.unavailable.sentence,
      type: "info",
    });
    return;
  }
  if (answer.look?.running) open();
  toast.add({
    title: answer.why,
    type: "info",
    ...(answer.look && !answer.look.running
      ? { actionProps: { children: "Open", onClick: open } }
      : {}),
  });
}

/** A Look now that failed, said where every other failure of a pressed button is: a toast. */
export function sayLookFailed(error: Error): void {
  toast.add({
    title: "Couldn't look now",
    description: failureSaid(error),
    type: "error",
  });
}

/** How long a queued look is waited for to start before the button lets go and says so. */
export const LOOK_START_WAIT_MS = 30 * 60_000;

/** The looks pressed for and not ended yet, by check-in: each one's way to stop following it. */
const followed = new Map<string, () => void>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};

/**
 * Whether a look pressed for on this check-in is queued or under way and not ended yet: every Look now
 * of it reads as working until then, wherever it was pressed.
 */
export function useLookFollowed(checkInId: string | undefined): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => checkInId !== undefined && followed.has(checkInId),
  );
}

/** What `followLook` needs of a query observer that selects a check-in's newest run. */
type RunsObserved = {
  subscribe: (
    listener: (result: { data: LastCheckIn | null | undefined }) => void,
  ) => () => void;
  getCurrentResult: () => { data: LastCheckIn | null | undefined };
};

/** Stop following every look: a test's page load is not the last one's. */
export function forgetFollowedLooks(): void {
  for (const stop of [...followed.values()]) stop();
}

/**
 * Follow the look a press queued until it ends, then say what it found: the check-in's newest run
 * (`runs`, read again on the server's word as every read of it is) is watched outside any screen, so
 * the answer comes wherever the person went meanwhile.
 *
 * The look is the first run newer than the one there was at the press (`before`): one Look now
 * started, or one that started since the press. A run older than the press that the page hadn't read
 * yet is not it.
 */
export function followLook({
  checkInId,
  before,
  pressedAt,
  runs,
  found,
  ended: say = sayLookEnded,
}: {
  /**
   * What is said once it ends, in place of the look's own words (`sayLookEnded`): Inbox's Check now says
   * it in the design's words ("One new finding from …", "No new findings").
   */
  ended?: (run: LastCheckIn, found: () => void) => void;
  checkInId: string;
  /** When the newest run there was at the press started, or null when there was none. */
  before: string | null;
  /** When it was pressed, on this device's clock. */
  pressedAt: number;
  /** The check-in's newest run, kept read: a query observer that selects it. */
  runs: RunsObserved;
  /** Open where what it raised is: the Tasks list. */
  found: () => void;
}): void {
  followed.get(checkInId)?.();
  let started = false;
  let ended = false;
  let unsubscribe = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    ended = true;
    clearTimeout(timer);
    unsubscribe();
    if (followed.get(checkInId) !== stop) return;
    followed.delete(checkInId);
    tell();
  };
  const seen = (run: LastCheckIn | null | undefined) => {
    if (ended || !run || run.startedAt === before) return;
    if (run.trigger !== "run_now" && Date.parse(run.startedAt) < pressedAt)
      return;
    started = true;
    if (lookRunning(run)) return;
    stop();
    say(run, found);
  };
  followed.set(checkInId, stop);
  tell();
  const off = runs.subscribe((result) => seen(result.data));
  if (ended) {
    off();
    return;
  }
  unsubscribe = off;
  timer = setTimeout(() => {
    if (started) return;
    stop();
    toast.add({
      title: "It hasn't started looking yet",
      description: "It looks as soon as it can.",
      type: "info",
    });
  }, LOOK_START_WAIT_MS);
  seen(runs.getCurrentResult().data);
}

/**
 * What a look pressed for found, said once it ends: how many things it raised, with Open to the Tasks
 * list where they are; that nothing from it needs the person; that it waits on them; or why it
 * couldn't look, in the server's sentence. The words are the ones its card and the Tasks list use.
 */
export function sayLookEnded(run: LastCheckIn, found: () => void): void {
  const open = { actionProps: { children: "Open", onClick: found } };
  if (lookWaitsOnYou(run)) {
    toast.add({ title: "Waiting for you", type: "info", ...open });
    return;
  }
  if (run.outcome === "raised") {
    toast.add({
      title:
        run.itemsRaised === 1
          ? "Found 1 thing"
          : `Found ${run.itemsRaised} things`,
      type: "info",
      ...open,
    });
    return;
  }
  if (run.outcome === "quiet") {
    toast.add({
      title: "Nothing from this look needs you now.",
      type: "info",
    });
    return;
  }
  // Skipped, stopped by OpenBot, or couldn't finish: why, in the server's sentence.
  toast.add({
    title: "Couldn't look now",
    ...(run.why ? { description: run.why } : {}),
    type: run.outcome === "failed" && !run.stopReason ? "error" : "info",
  });
}
