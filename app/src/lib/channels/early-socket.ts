import { CAPABILITIES_QUERY } from "@openbot/shared/client-capabilities";
import { equalJitter } from "@openbot/shared/retry-wait";
import { CAPABILITIES, CLIENT_NAME } from "@/lib/client";
import { keptByThePage } from "@/lib/page-memory";
import { apiSocketPath, socketUrl as buildSocketUrl } from "@/lib/socket-url";

/**
 * THE CONVERSATION EVENTS SOCKET OPENS BEFORE THE PAGE'S FIRST READS, SO NOTHING SAID BETWEEN A
 * READ'S ANSWER AND THE SOCKET GOING LIVE IS MISSED.
 *
 * The socket was opened by the screen that keeps the lists live (`useChannelEvents`), in the same
 * commit as the page's first reads. A socket goes live a round trip or more after it is opened, so
 * every first read went out before it, and anything said in between (a take over, a new request, a
 * hint) was never heard: the first opening read the conversation lists again for it, and left out
 * every other list the socket keeps current.
 *
 * So the sign-in gate (routes/_authed.tsx) opens it here as soon as it knows somebody is signed in,
 * while its other questions are out, and waits for it to go live before it lets the page draw, for
 * at most a moment ({@link EVENTS_SOCKET_WAIT_MS}). Every read of the page starts after that.
 * Subscribe, keep what arrives, read, then apply: as Ably says to attach before reading history
 * (`untilAttach`), Pusher to read once `pusher:subscription_succeeded` is heard, Centrifugo to
 * subscribe and keep publications until the state is read, and as Firebase's listener does in one.
 *
 * The screen then takes this socket as its own (`takeEarlySocket`), with everything it heard until
 * then, in order, so its own handling of an opening, a refusal, a close and a reconnect is the same as
 * for a socket it opened itself. One socket a tab: the gate opens none while the screen holds one.
 *
 * Nothing here is ever logged: not the address, nor anything the socket carries.
 */

/** What the socket heard before the screen took it, in the order it heard it. */
export type Heard =
  | { kind: "open" }
  | { kind: "message"; data: unknown }
  | { kind: "close"; code: number; reason: string; wasClean: boolean };

/** The socket as the screen takes it. */
export type EarlySocket = {
  socket: WebSocket;
  heard: Heard[];
  /**
   * Whether the page's reads were let go only after this socket was live. Then nothing they answered
   * can predate it, and its first opening reads nothing again.
   */
  readsAfterLive: boolean;
};

type Held = EarlySocket & {
  /** Who was signed in when it was opened: the session it carries is theirs. */
  personId: string;
  /** Told once when the socket opens or closes, whichever first. */
  waiters: (() => void)[];
  settled: boolean;
  forgetTimer: ReturnType<typeof setTimeout> | undefined;
  stopListening: () => void;
};

/**
 * The longest the gate waits for the socket to go live, drawn between half of this and all of it
 * (`equalJitter`): 250 to 500 ms. The socket is opened while the gate's own questions are out, so on
 * a load it is live before they are answered and the wait is nothing. Slower than this, or refused,
 * and the page draws anyway, the first opening reading the lists again as before.
 */
export const EVENTS_SOCKET_WAIT_MS = 500;

/** A socket nobody took (the page drew something else) is closed after this. */
const UNTAKEN_MS = 15_000;

/** More than this heard before the screen took it, and it is let go: the screen opens its own. */
const MOST_HEARD = 1_000;

let held: Held | undefined;
/** How many screens hold a socket of their own now: while one does, the gate opens none. */
let screensHolding = 0;

/**
 * The socket's address. It names the newer messages this app understands in its query, as every
 * request does in its OpenBot-Capabilities header (`lib/client.ts`): a browser can't set a header on
 * a WebSocket. It names this app too (`client`), as the OpenBot-Client header does, so a socket
 * OpenBot refuses is logged with the app that asked. The session goes as on every request: the
 * browser's own cookie.
 */
export function conversationEventsUrl(): string {
  const query = new URLSearchParams({
    [CAPABILITIES_QUERY]: CAPABILITIES,
    client: CLIENT_NAME,
  });
  return `${buildSocketUrl(apiSocketPath("/conversation-events"))}?${query}`;
}

function settle(socket: Held): void {
  if (socket.settled) return;
  socket.settled = true;
  for (const waiter of socket.waiters.splice(0)) waiter();
}

/**
 * Open the socket now, for the page about to draw, for `personId`: once somebody is known to be
 * signed in, never on a hover. Nothing when one is open for them already, or a screen holds its own.
 * One opened for somebody else (the tab signed in again as another person) goes first.
 */
export function openEventsSocketEarly(personId: string): void {
  if (held && held.personId !== personId) letGoOfEarlySocket();
  if (held || screensHolding > 0 || typeof WebSocket !== "function") return;
  let socket: WebSocket;
  try {
    socket = new WebSocket(conversationEventsUrl());
  } catch {
    return;
  }
  const heard: Heard[] = [];
  const opened = () => {
    heard.push({ kind: "open" });
    settle(early);
  };
  const message = (event: MessageEvent) => {
    heard.push({ kind: "message", data: event.data });
    if (heard.length > MOST_HEARD) letGoOfEarlySocket();
  };
  const closed = (event: CloseEvent) => {
    heard.push({
      kind: "close",
      code: event.code,
      reason: event.reason,
      wasClean: event.wasClean,
    });
    settle(early);
  };
  socket.addEventListener("open", opened);
  socket.addEventListener("message", message);
  socket.addEventListener("close", closed);
  const early: Held = {
    personId,
    socket,
    heard,
    readsAfterLive: false,
    waiters: [],
    settled: false,
    forgetTimer: setTimeout(letGoOfEarlySocket, UNTAKEN_MS),
    stopListening: () => {
      socket.removeEventListener("open", opened);
      socket.removeEventListener("message", message);
      socket.removeEventListener("close", closed);
    },
  };
  held = early;
}

/**
 * Wait for the socket opened early to go live, for at most `waitMs`: at once when there is none, when
 * it was refused or closed before opening, or when it is live already. Reads let go after this, with
 * the socket live, are marked so (`readsAfterLive`).
 */
export function waitForEventsSocket(
  waitMs: number = equalJitter(EVENTS_SOCKET_WAIT_MS),
): Promise<void> {
  const early = held;
  if (!early) return Promise.resolve();
  const live = () => {
    if (held === early && early.socket.readyState === WebSocket.OPEN)
      early.readsAfterLive = true;
  };
  if (early.settled) {
    live();
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(done, waitMs);
    function done() {
      clearTimeout(timer);
      live();
      resolve();
    }
    early.waiters.push(done);
  });
}

/**
 * The socket opened early, for the screen that keeps the lists live to take as its own, with what it
 * heard until now; undefined when there is none. Taken once.
 */
export function takeEarlySocket(): EarlySocket | undefined {
  const early = held;
  if (!early) return undefined;
  held = undefined;
  clearTimeout(early.forgetTimer);
  early.stopListening();
  settle(early);
  return {
    socket: early.socket,
    heard: early.heard,
    readsAfterLive: early.readsAfterLive,
  };
}

/**
 * Close the socket opened early that nobody took: the page drew no app (an account being deleted),
 * nobody is signed in any more, or it heard too much waiting.
 */
export function letGoOfEarlySocket(): void {
  const early = held;
  if (!early) return;
  held = undefined;
  clearTimeout(early.forgetTimer);
  early.stopListening();
  settle(early);
  try {
    early.socket.close();
  } catch {
    // Already closing.
  }
}

/** A screen holds a socket of its own from now until the returned function is called. */
export function holdingEventsSocket(): () => void {
  screensHolding += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    screensHolding -= 1;
  };
}

// Signed out (lib/auth/mutations.ts), and between tests, as a reload would: nothing of the last person's is kept open.
keptByThePage(letGoOfEarlySocket);
