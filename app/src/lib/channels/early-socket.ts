import { CAPABILITIES_QUERY } from "@openbot/shared/client-capabilities";
import { equalJitter } from "@openbot/shared/retry-wait";
import type { QueryClient } from "@tanstack/react-query";
import { CAPABILITIES, CLIENT_NAME } from "@/lib/client";
import { liveNow, noteReadStarts } from "@/lib/live/resync";
import { personalMemory } from "@/lib/personal-memory";
import { apiSocketPath, socketUrl as buildSocketUrl } from "@/lib/socket-url";

/**
 * THE CONVERSATION EVENTS SOCKET OPENS BEFORE THE PAGE'S FIRST READS, SO NOTHING SAID BETWEEN A
 * READ'S ANSWER AND THE SOCKET GOING LIVE IS MISSED.
 *
 * The socket was opened by the screen that keeps the lists live (`useChannelEvents`), in the same
 * commit as the page's first reads. A socket goes live a round trip or more after it is opened, so
 * every first read went out before it, and anything said in between (a take over, a new request, a
 * hint) was never heard: the first opening read the conversations and their lists again for it
 * (lib/live/resync.ts), and no other list the socket keeps current.
 *
 * So the sign-in gate (routes/_authed.tsx) opens it here as soon as it knows somebody is signed in,
 * while its other questions are out, and waits for it to go live before it lets the page draw, for
 * at most a moment ({@link EVENTS_SOCKET_WAIT_MS}). Every read of the page starts after that.
 * Subscribe, keep what arrives, read, then apply: as Ably says to attach before reading history
 * (`untilAttach`), Pusher to read once `pusher:subscription_succeeded` is heard, Centrifugo to
 * subscribe and keep publications until the state is read, and as Firebase's listener does in one.
 *
 * Which reads were asked before the socket was live is the one rule resync.ts keeps for every opening:
 * reads are noted from this socket's opening on (`noteReadStarts`), and its opening is kept with where
 * in that order it went live. On a load the page's reads all start after, so the first opening reads
 * nothing again. Where the wait ran out or the socket failed, some were asked before, and the first
 * opening reads those again, as it does for a socket the screen opened itself.
 *
 * The screen then takes this socket as its own (`takeEarlySocket`), with everything it heard until
 * then, in order, so its own handling of an opening, a refusal, a close and a reconnect is the same as
 * for a socket it opened itself. One socket a tab: the gate opens none while the screen holds one.
 *
 * What it heard is the signed-in person's own (their messages, their hints), and the session it
 * carries is theirs. So it is kept as theirs (`personalMemory`): never handed to anyone else, and let
 * go of, closed, with everything else of theirs the page keeps, as they sign out or another person
 * is answered as signed in (lib/auth/person-change.ts).
 *
 * Nothing here is ever logged: not the address, nor anything the socket carries.
 */

/** What the socket heard before the screen took it, in the order it heard it. */
export type Heard =
  /** It went live: `live` is where in the order of reads started it did (`liveNow`). */
  | { kind: "open"; live: number }
  | { kind: "message"; data: unknown }
  | { kind: "close"; code: number; reason: string; wasClean: boolean };

/** The socket as the screen takes it. */
export type EarlySocket = {
  socket: WebSocket;
  heard: Heard[];
};

type Held = EarlySocket & {
  /** Told once when the socket opens or closes, whichever first. */
  waiters: (() => void)[];
  settled: boolean;
  forgetTimer: ReturnType<typeof setTimeout> | undefined;
  /** Stops listening, and noting reads for it (the screen that takes it notes its own). */
  stopListening: () => void;
};

/**
 * The longest the gate waits for the socket to go live, drawn between half of this and all of it
 * (`equalJitter`): 250 to 500 ms. The socket is opened while the gate's own questions are out, so on
 * a load it is live before they are answered and the wait is nothing. Slower than this, or refused,
 * and the page draws anyway, the first opening reading again what was asked before it was live.
 */
export const EVENTS_SOCKET_WAIT_MS = 500;

/** A socket nobody took (the page drew something else) is closed after this. */
const UNTAKEN_MS = 15_000;

/** More than this heard before the screen took it, and it is let go: the screen opens its own. */
const MOST_HEARD = 1_000;

/** Stops it being heard or waited for, and its timer: what taking it and letting go of it share. */
function release(early: Held): void {
  clearTimeout(early.forgetTimer);
  early.stopListening();
  settle(early);
}

/** The socket held for the signed-in person, under their name and organization. */
const kept = personalMemory<Held>("early-socket:", (early) => {
  release(early);
  try {
    early.socket.close();
  } catch {
    // Already closing.
  }
});
const EVENTS = "conversation-events";

/**
 * The signed-in person's socket; one held under any other name (a person or an organization no longer
 * the tab's) is let go of first, so a tab never holds two.
 */
function ours(): Held | undefined {
  const mine = kept.get(EVENTS);
  if ([...kept.values()].some((one) => one !== mine)) kept.clear();
  return kept.get(EVENTS);
}

/** How many screens hold a socket of their own now: while one does, the gate opens none. */
let screensHolding = 0;

/**
 * The socket's address. It names the newer messages this app understands in its query, as every
 * request does in its OpenBot-Capabilities header (`lib/client.ts`): a browser can't set a header on
 * a WebSocket. It names this app too (`client`), as the OpenBot-Client header does, so a socket
 * OpenBot refuses is logged with the app that asked. The session goes as on every request: the
 * browser's own cookie. Opened again after a drop, it names where the last one left off (`resume`,
 * lib/live/resume-cursor.ts).
 */
export function conversationEventsUrl(
  resume: Record<string, string> = {},
): string {
  const query = new URLSearchParams({
    [CAPABILITIES_QUERY]: CAPABILITIES,
    client: CLIENT_NAME,
    ...resume,
  });
  return `${buildSocketUrl(apiSocketPath("/conversation-events"))}?${query}`;
}

function settle(socket: Held): void {
  if (socket.settled) return;
  socket.settled = true;
  for (const waiter of socket.waiters.splice(0)) waiter();
}

/**
 * Open the socket now, for the page about to draw, for the person signed in, noting the reads of
 * `queryClient` from now on: once somebody is known to be signed in, never on a hover. Nothing when one
 * is open for them already, a screen holds its own, or nobody is known.
 */
export function openEventsSocketEarly(queryClient: QueryClient): void {
  if (ours() || screensHolding > 0 || typeof WebSocket !== "function") return;
  if (kept.keyFor(EVENTS) === undefined) return;
  // Noted before the socket is asked for, as the screen notes them for its own (`resync`).
  const stopNoting = noteReadStarts(queryClient);
  let socket: WebSocket;
  try {
    socket = new WebSocket(conversationEventsUrl());
  } catch {
    stopNoting();
    return;
  }
  const heard: Heard[] = [];
  const opened = () => {
    heard.push({ kind: "open", live: liveNow() });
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
    socket,
    heard,
    waiters: [],
    settled: false,
    forgetTimer: setTimeout(letGoOfEarlySocket, UNTAKEN_MS),
    stopListening: () => {
      socket.removeEventListener("open", opened);
      socket.removeEventListener("message", message);
      socket.removeEventListener("close", closed);
      stopNoting();
    },
  };
  kept.set(EVENTS, early);
}

/**
 * Wait for the socket opened early to go live, for at most `waitMs`: at once when there is none, when
 * it was refused or closed before opening, or when it is live already.
 */
export function waitForEventsSocket(
  waitMs: number = equalJitter(EVENTS_SOCKET_WAIT_MS),
): Promise<void> {
  const early = ours();
  if (!early || early.settled) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, waitMs);
    function done() {
      clearTimeout(timer);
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
  const early = ours();
  if (!early) return undefined;
  kept.delete(EVENTS);
  release(early);
  return { socket: early.socket, heard: early.heard };
}

/**
 * Close the socket opened early that nobody took: the page drew no app (an account being deleted),
 * nobody is signed in any more, or it heard too much waiting. A sign-out and another person arriving
 * close it with the rest of the person's own (`personalMemory`).
 */
export function letGoOfEarlySocket(): void {
  kept.clear();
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
