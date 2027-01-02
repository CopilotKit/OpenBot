import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { askWhoIsSignedIn } from "@/lib/auth/session-check";
import {
  type WindowAttention,
  watchWindowAttention,
  windowAttention,
} from "@/lib/desktop/window-attention";
import { waitAfterFailure } from "@/lib/failure-wait";
import { type Hint, hintsSent, onHint } from "@/lib/live/hinted";
import { queryClient } from "@/query-client";
import {
  BOT_GONE,
  type ControlState,
  cancelControl,
  readControlOrGone,
  releaseControl,
  SIGNED_OUT,
  takeControl,
} from "./control";
import { nextReadIn, STEADY_READS } from "./poll-pace";

export type ControlAction = "take" | "release" | "cancel";
type Action = ControlAction;
type Snapshot = {
  control: ControlState | null;
  busy: boolean;
  /**
   * What the press that is going asks for, while `busy`: every view of this computer says the same ("Handing back…")
   * from the press until the server's answer, the status line and the button alike. One view saying "You have control"
   * while another offered Take control was the wheel read two ways.
   */
  changing: Action | null;
  /**
   * When a press last turned the wheel (the server's answer to it), by the page's clock: every control on it, a
   * Take control just under the pointer or a Hand back in the screen the take opened, lets that double click pass
   * (lib/swap-press.ts).
   */
  turnedAt: number | null;
  problem: string | null;
  /**
   * The last read was refused because this person may not reach the Bot's computer (`BOT_GONE`): a teammate on a
   * private Bot shared with them, or a Bot taken from them. Nobody will ever have control to show them, so a view
   * says that (lib/computers/access.ts) and stops saying "Checking who has control…".
   */
  refused: boolean;
};
const EMPTY: Snapshot = {
  control: null,
  busy: false,
  changing: null,
  turnedAt: null,
  problem: null,
  refused: false,
};
type ControlStore = {
  getSnapshot: () => Snapshot;
  refresh: () => Promise<void>;
  /** `requestId` names the request a take answers, when the caller knows it better than the last read does. */
  change: (action: Action, requestId?: string) => Promise<boolean>;
  subscribe: (listener: () => void) => () => void;
};
const stores = new Map<string, ControlStore>();
/** How many reads in a row may fail before input is paused: two, about two to three seconds. */
const MISSED_READS_BEFORE_PAUSE = 2;
/** The pace of the read while something is moving. See `nextReadIn` for when it slows. */
const READ_EVERY_MS = 1000;

/** One authoritative poll and mutation gate per visible Bot, shared by chat, sidebar and modal. */
function createControlStore(computerId: string): ControlStore {
  let snapshot = EMPTY;
  let version = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading: AbortController | undefined;
  /** Reads in a row that could not reach the computer. See `refresh`. */
  let failures = 0;
  /** Why the last read failed, when it did: how long the next waits (`waitAfterFailure`). */
  let lastFailure: unknown;
  /** Reads in a row that answered what the one before did, which slows the next (`nextReadIn`). */
  let unchanged = 0;
  /** The last read answered that the Bot is not this person's to use, or that nobody is signed in. See `read`. */
  let gone = false;
  let stopWatching: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: Snapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  let attention: WindowAttention = windowAttention();
  /**
   * Ask again when the pace says (`nextReadIn`), in place of whatever was planned: nothing while the window is out of
   * sight, rarely while OpenBot Desktop is behind another app, and less often the longer the answer stays the same.
   * A wheel changing hands settles within a read or two, so that is watched at full pace.
   */
  const schedule = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!listeners.size || gone) return;
    /*
     * READ AGAIN ON THE SERVER'S WORD. Who has the wheel, a request for a person, a hand-over finishing
     * and the computer starting or sleeping are all announced (the `computers` hint, `lib/live`), so the
     * wheel is read when one about this computer arrives (`onComputerHint`). It was read every second on
     * every open conversation of a Bot with a computer, whether or not anybody looked at it: 60 requests
     * a minute. From such a server only a read that did not come back, or a hand-over under way, is
     * asked again on the pace below; a server that sends no such hint has it read on the pace, as before.
     */
    if (
      hintsSent("computers") &&
      failures === 0 &&
      !snapshot.control?.transitioning
    )
      return;
    const paced = nextReadIn(
      attention,
      snapshot.control?.transitioning ? 0 : unchanged,
      READ_EVERY_MS,
    );
    if (paced === null) return;
    /*
     * A READ THAT FAILED IS ASKED AGAIN LATER EACH TIME, never sooner than the server said, and not on
     * a timer at all when asking again can't change the answer (`failure-wait.ts`). Seen in real
     * use: a computer that could not be reached was asked every second for as long as the
     * conversation stayed open, and a 429 was asked again a second later whatever it said, so one tab
     * was refused on every other read too. Looking at the window again, or a hint about this
     * computer, still reads at once.
     */
    const wait =
      failures > 0
        ? waitAfterFailure(lastFailure, failures, READ_EVERY_MS)
        : paced;
    if (wait === null) return;
    timer = setTimeout(() => {
      timer = undefined;
      // A read or a change under way plans the next read when it is done.
      if (!snapshot.busy && !reading) void refresh();
    }, wait);
  };
  const refresh = async () => {
    const mine = version;
    reading?.abort();
    const abort = new AbortController();
    reading = abort;
    lastFailure = undefined;
    const answer = await readControlOrGone(
      computerId,
      abort.signal,
      (error) => {
        lastFailure = error;
      },
    ).catch(() => null);
    if (reading === abort) reading = undefined;
    if (abort.signal.aborted || mine !== version || snapshot.busy) return;
    read(answer);
    schedule();
  };
  const read = (answer: Awaited<ReturnType<typeof readControlOrGone>>) => {
    /*
     * The Bot is not one this person can use any more: it was deleted, or shared with a team they
     * were taken out of while this screen was open. Nothing is reconnecting, so nothing says so, and
     * the read is not asked again every second (it was, 55 times in one capture of an open
     * conversation). Coming back to the tab asks once more, in case the Bot is theirs again.
     */
    /*
     * Nobody is signed in any more: signed out elsewhere, by an admin, or the session ran out. The
     * same as a Bot that is gone, the read stops (it went on every second or two for hours, in a tab
     * signed out since the afternoon), and the app is asked to find out who is signed in, which
     * takes the tab to signing in again (`askWhoIsSignedIn`).
     */
    gone = answer === BOT_GONE || answer === SIGNED_OUT;
    const refused = answer === BOT_GONE;
    if (gone) {
      failures = 0;
      if (answer === SIGNED_OUT) void askWhoIsSignedIn(queryClient);
      if (snapshot.control || snapshot.problem || snapshot.refused !== refused)
        publish({ ...snapshot, control: null, problem: null, refused });
      return;
    }
    // Reachable again (the tab came back to a Bot that is theirs once more): no longer refused, and that is news.
    const wasRefused = snapshot.refused;
    if (wasRefused) snapshot = { ...snapshot, refused: false };
    const control =
      answer === BOT_GONE || answer === SIGNED_OUT ? null : answer;
    /*
     * One read that did not come back is not news. It used to blank the control state at once, which
     * took the wheel off a person mid-sentence: their keyboard stopped being forwarded and every key
     * they held was let go over there, for a hiccup the next read a second later recovered from. The
     * computer still refuses input from anybody not holding the wheel, whatever this shows.
     */
    failures = control ? 0 : failures + 1;
    // A read that did not come back is not a wheel standing still: the next one is not put off.
    if (!control) unchanged = 0;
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
      !wasRefused &&
      problem === snapshot.problem &&
      JSON.stringify(control) === JSON.stringify(snapshot.control)
    ) {
      if (control) unchanged += 1;
      return;
    }
    unchanged = 0;
    publish({ ...snapshot, control, problem });
  };
  // Keep the same store through Strict Mode resubscriptions and pending mutations.
  const disposeWhenUnused = () =>
    queueMicrotask(() => {
      if (!listeners.size && !snapshot.busy && stores.get(computerId) === store)
        stores.delete(computerId);
    });
  const change = async (
    action: Action,
    answering?: string,
  ): Promise<boolean> => {
    if (snapshot.busy || snapshot.control?.transitioning) return false;
    const control = snapshot.control;
    /*
     * ONLY THE CURRENT REQUEST CAN BE ANSWERED. A card, a panel and the full-size view each carry the id of the
     * request they were drawn for, and every surface reads this one store. A press on one drawn for a request that
     * has since ended (a second request, another tab's hand-back) cancelled or released whatever request was current
     * instead. It is ignored here, before anything is sent; the server refuses one that slips past (409).
     */
    if (
      action !== "take" &&
      answering !== undefined &&
      control?.request?.id !== answering
    )
      return false;
    const requestId = answering ?? control?.request?.id;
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
    publish({ ...snapshot, busy: true, changing: action, problem: null });
    try {
      const next =
        action === "take"
          ? await takeControl(
              computerId,
              answering ?? (control?.requested ? requestId : undefined),
            )
          : requestId
            ? action === "release"
              ? await releaseControl(computerId, requestId)
              : await cancelControl(computerId, requestId)
            : null;
      publish({
        ...snapshot,
        control: next ?? control,
        busy: false,
        changing: null,
        turnedAt: next ? Date.now() : snapshot.turnedAt,
        problem: next
          ? null
          : "Control could not be changed. Check the connection and retry.",
      });
      return next !== null;
    } catch {
      publish({
        ...snapshot,
        busy: false,
        changing: null,
        problem: "The computer could not be reached. Retry when it reconnects.",
      });
      return false;
    } finally {
      // The person just acted: what follows is watched at full pace.
      unchanged = 0;
      schedule();
      disposeWhenUnused();
    }
  };
  /*
   * Looked at again (the tab shown, OpenBot Desktop back in front): read at once, at full pace from then on. Even a
   * Bot that was gone is asked once more, in case it is theirs again. Out of sight, or behind another app: only the
   * next read moves.
   */
  const onAttention = (next: WindowAttention) => {
    const before = attention;
    attention = next;
    if (next === "hidden" || (next === "unfocused" && before === "shown")) {
      schedule();
      return;
    }
    unchanged = 0;
    if (!snapshot.busy && !reading) void refresh();
  };
  // Anything the person presses on the page: a read put off because nothing moved comes round within a second.
  const onActivity = () => {
    if (unchanged < STEADY_READS) return;
    unchanged = 0;
    schedule();
  };
  // A hint about this computer (or about every computer): read at once, unless nobody can see it.
  const onComputerHint = (hint: Hint) => {
    if (!hint.changed.includes("computers")) return;
    if (hint.botId !== undefined && hint.botId !== computerId) return;
    if (attention !== "hidden" && !snapshot.busy) void refresh();
  };
  let stopHearing: (() => void) | undefined;
  const store: ControlStore = {
    getSnapshot: () => snapshot,
    // Asked for by the person (Retry): as fresh as a change.
    refresh: () => {
      unchanged = 0;
      return refresh();
    },
    change,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (!stopWatching) {
        attention = windowAttention();
        unchanged = 0;
        stopWatching = watchWindowAttention({
          attention: onAttention,
          activity: onActivity,
        });
        if (!snapshot.busy) void refresh();
        stopHearing = onHint(onComputerHint);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        clearTimeout(timer);
        timer = undefined;
        stopWatching?.();
        stopWatching = undefined;
        stopHearing?.();
        stopHearing = undefined;
        reading?.abort();
        version++;
        disposeWhenUnused();
      };
    },
  };
  return store;
}
/**
 * Take the wheel for the person, answering the request that asked for them (a sign-in they chose to finish by hand),
 * through the same store every view of this computer reads, so each of them shows the person holding it at once.
 * Pressing "Take over to sign in" is the person taking over: ChatGPT's "Take over browser", Gemini's "Take control"
 * and Chrome's "Take over task" all put them at the wheel with that one press, never a second "Take control".
 */
export async function takeComputerFor(
  computerId: string,
  requestId: string | null | undefined,
): Promise<boolean> {
  let store = stores.get(computerId);
  if (!store) {
    store = createControlStore(computerId);
    stores.set(computerId, store);
  }
  /*
   * ALREADY AT THE WHEEL FOR IT, NOTHING TO TAKE. A person who took over, reloaded, and pressed "Open the Bot's
   * browser" again holds this very request: taking it a second time asked the computer for a wheel already in their
   * hands. Read first when nothing has been read here yet.
   */
  if (!store.getSnapshot().control) await store.refresh();
  const held = store.getSnapshot().control;
  if (
    held?.holder === "human" &&
    !held.transitioning &&
    requestId &&
    held.request?.id === requestId
  )
    return true;
  return store.change("take", requestId ?? undefined);
}

const noSubscription = () => () => undefined;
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
 * The computer's wheel as the shared read holds it, and the read itself, without who is looking: for a view that only
 * needs to know what is asked, such as a conversation finding which of its steps waits on the person. Nothing is
 * read while it is not `enabled`, not even who is signed in.
 */
export function useComputerControlState(computerId: string, enabled = true) {
  let store = enabled ? stores.get(computerId) : undefined;
  if (enabled && !store) {
    store = createControlStore(computerId);
    stores.set(computerId, store);
  }
  const snapshot = useSyncExternalStore(
    store?.subscribe ?? noSubscription,
    store?.getSnapshot ?? emptySnapshot,
    emptySnapshot,
  );
  return { snapshot, store };
}

export function useComputerControl(computerId: string, enabled = true) {
  const { snapshot, store } = useComputerControlState(computerId, enabled);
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
