import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient } from "@tanstack/react-query";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import {
  holdingEventsSocket,
  letGoOfEarlySocket,
  openEventsSocketEarly,
  takeEarlySocket,
  waitForEventsSocket,
} from "@/lib/channels/early-socket";

/*
 * THE SOCKET THE SIGN-IN GATE OPENS BEFORE THE PAGE'S READS: ONE A TAB, THE SIGNED-IN PERSON'S, AND
 * NEVER A WAIT ON ONE THAT CAN'T GO LIVE (lib/channels/early-socket.ts).
 *
 * The gate waits for it only while it may still go live: a socket refused or closed before it opened
 * lets the page go at once. Signing out closes it; a tab signed in as somebody else opens its own;
 * while the screen holds a socket of its own, the gate opens none. Against a stand-in that behaves as
 * a browser's WebSocket does: listeners and handler properties, CONNECTING until the server answers,
 * then an open or a close.
 */

class StandIn {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static made: StandIn[] = [];
  readyState = 0;
  closedByPage = false;
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  private listeners = new Map<string, Set<(event: Event) => void>>();
  constructor(readonly url: string) {
    StandIn.made.push(this);
  }
  addEventListener(type: string, listener: (event: Event) => void) {
    const all = this.listeners.get(type) ?? new Set();
    all.add(listener);
    this.listeners.set(type, all);
  }
  removeEventListener(type: string, listener: (event: Event) => void) {
    this.listeners.get(type)?.delete(listener);
  }
  /** What a browser does: the listeners, then the handler property. */
  private fire(type: "open" | "close", event: Event) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
    if (type === "open") this.onopen?.(event);
    else this.onclose?.(event as CloseEvent);
  }
  /** The server accepts it. */
  accept() {
    this.readyState = 1;
    this.fire("open", new Event("open"));
  }
  /** The server refuses it before it opens, as a browser reports it. */
  refuse() {
    this.readyState = 3;
    this.fire("close", new CloseEvent("close", { code: 1006 }));
  }
  close() {
    this.closedByPage = true;
    this.readyState = 3;
  }
  send() {}
}

const NativeWebSocket = globalThis.WebSocket;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.WebSocket = StandIn as unknown as typeof WebSocket;
});
afterAll(async () => {
  globalThis.WebSocket = NativeWebSocket;
  await GlobalRegistrator.unregister();
});
beforeEach(() => {
  letGoOfEarlySocket();
  StandIn.made = [];
});

const last = () => StandIn.made.at(-1) as StandIn;

test("a socket refused before it opens lets the page's reads go at once, and they are not taken as after it was live", async () => {
  openEventsSocketEarly("dana");
  const waiting = waitForEventsSocket(60_000);
  last().refuse();
  // Resolved by the refusal, not the wait: a hang here would be the test's own time limit's.
  await waiting;
  const taken = takeEarlySocket();
  expect(taken?.readsAfterLive).toBe(false);
  // Its refusal goes to the screen, which handles it as it would its own socket's.
  expect(taken?.heard.map((one) => one.kind)).toEqual(["close"]);
}, 5_000);

test("a socket live before the wait lets the reads go at once, as after it was live", async () => {
  openEventsSocketEarly("dana");
  last().accept();
  await waitForEventsSocket(60_000);
  expect(takeEarlySocket()?.readsAfterLive).toBe(true);
}, 5_000);

test("signing out closes the socket opened for the person, and the next sign-in opens its own", () => {
  openEventsSocketEarly("dana");
  const dana = last();
  // What the sign-out does once the server has signed the person out.
  signOutMutationOptions(new QueryClient()).onSuccess?.(
    { leaving: false },
    undefined,
    undefined,
    undefined as never,
  );
  expect(dana.closedByPage).toBe(true);
  expect(takeEarlySocket()).toBeUndefined();

  openEventsSocketEarly("sam");
  expect(StandIn.made).toHaveLength(2);
  expect(takeEarlySocket()?.socket).toBe(last() as unknown as WebSocket);
});

test("a tab signed in as somebody else closes the last person's socket and opens its own", () => {
  openEventsSocketEarly("dana");
  const dana = last();
  openEventsSocketEarly("sam");
  expect(dana.closedByPage).toBe(true);
  expect(StandIn.made).toHaveLength(2);
});

test("one socket a tab: none opened again for the same person, nor while the screen holds its own", () => {
  openEventsSocketEarly("dana");
  openEventsSocketEarly("dana");
  expect(StandIn.made).toHaveLength(1);
  takeEarlySocket();
  const release = holdingEventsSocket();
  openEventsSocketEarly("dana");
  expect(StandIn.made).toHaveLength(1);
  release();
  openEventsSocketEarly("dana");
  expect(StandIn.made).toHaveLength(2);
});
