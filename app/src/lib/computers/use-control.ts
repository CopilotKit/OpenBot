import { useQuery } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { type Hint, hintsSent, onHint } from "@/lib/live/hinted";
import { queryClient } from "@/query-client";
import {
  BOT_GONE,
  type ControlState,
  cancelControl,
  readControlOrGone,
  releaseControl,
  takeControl,
} from "./control";

type Action = "take" | "release" | "cancel";
type Snapshot = {
  control: ControlState | null;
  busy: boolean;
  problem: string | null;
};
const EMPTY: Snapshot = { control: null, busy: false, problem: null };
type ControlStore = {
  getSnapshot: () => Snapshot;
  refresh: () => Promise<void>;
  change: (action: Action) => Promise<boolean>;
  /** `watching`: the one subscribing shows the computer itself, not only a sign of it. */
  subscribe: (listener: () => void, watching: boolean) => () => void;
};

/**
 * How often a computer nobody is watching is read, on a server that sends no hint when its wheel
 * changes hands: often enough for the Computer button's "needs you" mark to follow.
 */
const UNWATCHED_READ_MS = 30_000;
const stores = new Map<string, ControlStore>();
/** How many reads in a row may fail before input is paused: two, about two seconds. */
const MISSED_READS_BEFORE_PAUSE = 2;

/** One authoritative poll and mutation gate per visible Bot, shared by chat, sidebar and modal. */
function createControlStore(computerId: string): ControlStore {
  let snapshot = EMPTY;
  let version = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let reading: AbortController | undefined;
  /** Reads in a row that could not reach the computer. See `refresh`. */
  let failures = 0;
  /** The last read answered that the Bot is not this person's to use. See `refresh`. */
  let gone = false;
  const listeners = new Set<() => void>();
  /** The subscribers that show the computer itself (its screen, terminal, or the sheet over a chat). */
  let watchers = 0;
  /** When it was last read, for the slow read of a computer nobody watches. */
  let readAt = 0;
  const publish = (next: Snapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const refresh = async () => {
    readAt = Date.now();
    const mine = version;
    reading?.abort();
    const abort = new AbortController();
    reading = abort;
    const answer = await readControlOrGone(computerId, abort.signal).catch(
      () => null,
    );
    if (reading === abort) reading = undefined;
    if (abort.signal.aborted || mine !== version || snapshot.busy) return;
    /*
     * The Bot is not one this person can use any more: it was deleted, or shared with a team they
     * were taken out of while this screen was open. Nothing is reconnecting, so nothing says so, and
     * the read is not asked again every second (it was, 55 times in one capture of an open
     * conversation). Coming back to the tab asks once more, in case the Bot is theirs again.
     */
    gone = answer === BOT_GONE;
    if (gone) {
      failures = 0;
      if (snapshot.control || snapshot.problem)
        publish({ ...snapshot, control: null, problem: null });
      return;
    }
    const control = answer === BOT_GONE ? null : answer;
    /*
     * One read that did not come back is not news. It used to blank the control state at once, which
     * took the wheel off a person mid-sentence: their keyboard stopped being forwarded and every key
     * they held was let go over there, for a hiccup the next read a second later recovered from. The
     * computer still refuses input from anybody not holding the wheel, whatever this shows.
     */
    failures = control ? 0 : failures + 1;
    if (!control && failures < MISSED_READS_BEFORE_PAUSE && snapshot.control)
      return;
    const problem = control
      ? snapshot.problem?.startsWith("Reconnecting:")
        ? null
        : snapshot.problem
      : "Reconnecting: browser ownership could not be checked. Input is paused.";
    // The same answer as last time changes nothing on screen, so nothing is told. Every view of the
    // computer re-rendered once a second for a state that had not moved.
    if (
      problem === snapshot.problem &&
      JSON.stringify(control) === JSON.stringify(snapshot.control)
    )
      return;
    publish({ ...snapshot, control, problem });
  };
  // Keep the same store through Strict Mode resubscriptions and pending mutations.
  const disposeWhenUnused = () =>
    queueMicrotask(() => {
      if (!listeners.size && !snapshot.busy && stores.get(computerId) === store)
        stores.delete(computerId);
    });
  const change = async (action: Action): Promise<boolean> => {
    if (snapshot.busy || snapshot.control?.transitioning) return false;
    const control = snapshot.control;
    const requestId = control?.request?.id;
    if (action !== "take" && !requestId) {
      publish({
        ...snapshot,
        problem:
          "The handoff request could not be identified. Retry the connection.",
      });
      return false;
    }
    version++;
    reading?.abort();
    publish({ ...snapshot, busy: true, problem: null });
    try {
      const next =
        action === "take"
          ? await takeControl(
              computerId,
              control?.requested ? requestId : undefined,
            )
          : requestId
            ? action === "release"
              ? await releaseControl(computerId, requestId)
              : await cancelControl(computerId, requestId)
            : null;
      publish({
        control: next ?? control,
        busy: false,
        problem: next
          ? null
          : "Control could not be changed. Check the connection and retry.",
      });
      return next !== null;
    } catch {
      publish({
        ...snapshot,
        busy: false,
        problem: "The computer could not be reached. Retry when it reconnects.",
      });
      return false;
    } finally {
      disposeWhenUnused();
    }
  };
  const refreshWhenShown = () => {
    if (!document.hidden && !snapshot.busy && !reading) void refresh();
  };
  /*
   * READ AGAIN ON THE SERVER'S WORD. Who has the wheel, a request for a person, a hand-over finishing
   * and the computer starting or sleeping are all announced (the `computers` hint, `lib/live`), so the
   * wheel is read when one about this computer arrives. It was read every second on every open
   * conversation of a Bot with a computer, whether or not anybody looked at it: 60 requests a minute.
   * A server that sends no such hint has it read every second as before while somebody watches the
   * computer (its screen, its terminal, the sheet over a conversation), and every half minute while
   * only a sign of it shows (the Computer button's "needs you").
   */
  const pollTick = () => {
    if (document.hidden || gone || snapshot.busy || reading) return;
    if (hintsSent("computers")) {
      // A read that did not come back is tried again soon, since no tick follows it.
      if (failures > 0) void refresh();
      return;
    }
    if (watchers > 0 || Date.now() - readAt >= UNWATCHED_READ_MS)
      void refresh();
  };
  const onComputerHint = (hint: Hint) => {
    if (!hint.changed.includes("computers")) return;
    if (hint.botId !== undefined && hint.botId !== computerId) return;
    if (!document.hidden && !snapshot.busy) void refresh();
  };
  let stopHearing: (() => void) | undefined;
  const store: ControlStore = {
    getSnapshot: () => snapshot,
    refresh,
    change,
    subscribe: (listener: () => void, watching: boolean) => {
      listeners.add(listener);
      if (watching) watchers++;
      if (timer === undefined) {
        if (!snapshot.busy) void refresh();
        // Not while the tab is hidden: nobody is looking, and it is read again the moment they are.
        timer = setInterval(pollTick, 1000);
        stopHearing = onHint(onComputerHint);
        document.addEventListener("visibilitychange", refreshWhenShown);
      }
      return () => {
        listeners.delete(listener);
        if (watching) watchers--;
        if (listeners.size) return;
        clearInterval(timer);
        timer = undefined;
        stopHearing?.();
        stopHearing = undefined;
        document.removeEventListener("visibilitychange", refreshWhenShown);
        reading?.abort();
        version++;
        disposeWhenUnused();
      };
    },
  };
  return store;
}
const emptySnapshot = () => EMPTY;
/**
 * Whether a person other than the signed-in one holds the wheel.
 *
 * The control state names the holder (`heldBy`), and on a Bot shared by several people the wheel in somebody's hands is
 * not necessarily the hands of the person looking: telling them "You have control" and offering Hand back put them
 * at the controls of someone else's session, with their clicks reaching a browser that is recording somebody else. A
 * holder the state does not name (a take from before the wheel knew whose it was) or a signed-in person not known yet
 * reads as the person looking, as every take did before.
 */
export function heldByOther(
  control: ControlState | null,
  me: string | undefined,
): boolean {
  return (
    control?.holder === "human" &&
    control.heldBy !== undefined &&
    me !== undefined &&
    control.heldBy !== me
  );
}

/**
 * Who has a computer's wheel, shared by every view of that computer. `watching` is false for a view
 * that shows only a sign of the computer (its button's "needs you"), not the computer itself: on a
 * server that sends no hint when the wheel changes hands, a computer only signed is read every half
 * minute, a watched one every second.
 */
export function useComputerControl(
  computerId: string,
  enabled = true,
  watching = true,
) {
  let store = enabled ? stores.get(computerId) : undefined;
  if (enabled && !store) {
    store = createControlStore(computerId);
    stores.set(computerId, store);
  }
  const subscribe = useCallback(
    (listener: () => void) =>
      store ? store.subscribe(listener, watching) : () => undefined,
    [store, watching],
  );
  const snapshot = useSyncExternalStore(
    subscribe,
    store?.getSnapshot ?? emptySnapshot,
    emptySnapshot,
  );
  // The app's one client, passed rather than found through a provider: this hook runs in places drawn without one.
  const me = useQuery(currentUserQueryOptions(), queryClient).data?.id;
  return {
    ...snapshot,
    /** Someone other than the signed-in person holds the wheel: nothing here is theirs to drive or hand back. */
    someoneElse: heldByOther(snapshot.control, me),
    change: store?.change,
    refresh: store?.refresh,
  };
}
