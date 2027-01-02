import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// The browser's IndexedDB, to the spec: forgetting a person forgets what the device keeps for them.
import "fake-indexeddb/auto";
import { QueryClient } from "@tanstack/react-query";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import {
  holdingEventsSocket,
  letGoOfEarlySocket,
  openEventsSocketEarly,
  takeEarlySocket,
  waitForEventsSocket,
} from "@/lib/channels/early-socket";
import { channelKeys } from "@/lib/channels/queries";
import { noteReadStarts, readBeforeLive } from "@/lib/live/resync";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient as app } from "@/query-client";

/*
 * THE SOCKET THE SIGN-IN GATE OPENS BEFORE THE PAGE'S READS: ONE A TAB, THE SIGNED-IN PERSON'S, AND
 * NEVER A WAIT ON ONE THAT CAN'T GO LIVE (lib/channels/early-socket.ts).
 *
 * The gate waits for it only while it may still go live: a socket refused or closed before it opened
 * lets the page go at once. It is the person's own: signing out closes it, and so does another person
 * answered as signed in, through the one step that forgets everything of the last person's
 * (lib/auth/person-change.ts); with nobody known, none is opened; while the screen holds a socket of
 * its own, the gate opens none. Against a stand-in that behaves as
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
/** OpenBot answers `id` as the person signed in here, as the gate's question is answered. */
function answeredAs(id: string | null): void {
  app.setQueryData<AuthenticatedUser | null>(
    authKeys.currentUser(),
    id === null ? null : ({ id } as AuthenticatedUser),
  );
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.WebSocket = StandIn as unknown as typeof WebSocket;
  setCurrentOrganization("org_acme");
});
afterAll(async () => {
  globalThis.WebSocket = NativeWebSocket;
  setCurrentOrganization("default");
  await GlobalRegistrator.unregister();
});
beforeEach(() => {
  letGoOfEarlySocket();
  answeredAs("dana");
  StandIn.made = [];
});

const last = () => StandIn.made.at(-1) as StandIn;
/** The tab's query client, whose reads the gate notes while it holds a socket. */
const tab = new QueryClient();

/** A conversation read, as the page reads one: its answer holds what the server knew as it answered. */
const readConversation = (queryClient: QueryClient, id: string) =>
  queryClient.fetchQuery({
    queryKey: channelKeys.detail(id),
    queryFn: async () => ({ id }),
  });

test("a socket refused before it opens lets the page's reads go at once", async () => {
  openEventsSocketEarly(new QueryClient());
  const waiting = waitForEventsSocket(60_000);
  last().refuse();
  // Resolved by the refusal, not the wait: a hang here would be the test's own time limit's.
  await waiting;
  // Its refusal goes to the screen, which handles it as it would its own socket's.
  expect(takeEarlySocket()?.heard.map((one) => one.kind)).toEqual(["close"]);
}, 5_000);

test("reads asked once the early socket is live are known to be after it, and one asked before is not", async () => {
  const queryClient = new QueryClient();
  openEventsSocketEarly(queryClient);
  // The gate's own read, while the socket is still going live.
  await readConversation(queryClient, "before");
  last().accept();
  // Live before the wait: the page's reads go at once.
  await waitForEventsSocket(60_000);
  // The screen notes reads for itself before it takes the socket, as useChannelEvents does.
  const stopNoting = noteReadStarts(queryClient);
  const taken = takeEarlySocket();
  const opened = taken?.heard[0];
  if (opened?.kind !== "open") throw new Error("the opening wasn't kept");
  // The first opening's one rule (lib/live/resync.ts), as of where the socket went live.
  expect(readBeforeLive(queryClient, opened.live)).toBe(true);
  queryClient.removeQueries({ queryKey: channelKeys.detail("before") });
  await readConversation(queryClient, "after");
  expect(readBeforeLive(queryClient, opened.live)).toBe(false);
  stopNoting();
}, 5_000);

test("signing out closes the socket opened for the person, and the next sign-in opens its own", () => {
  openEventsSocketEarly(tab);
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

  answeredAs("sam");
  openEventsSocketEarly(tab);
  expect(StandIn.made).toHaveLength(2);
  expect(takeEarlySocket()?.socket).toBe(last() as unknown as WebSocket);
});

test("another person answered as signed in closes the last person's socket, and theirs is never handed on", () => {
  openEventsSocketEarly(tab);
  const dana = last();
  // The tab is somebody else's now, with no sign-out here (an embedding host switched people).
  answeredAs("sam");
  expect(dana.closedByPage).toBe(true);
  expect(takeEarlySocket()).toBeUndefined();
  openEventsSocketEarly(tab);
  expect(StandIn.made).toHaveLength(2);
  expect(takeEarlySocket()?.socket).toBe(last() as unknown as WebSocket);
});

test("with nobody signed in, none is opened", () => {
  answeredAs(null);
  openEventsSocketEarly(tab);
  expect(StandIn.made).toHaveLength(0);
});

test("one socket a tab: none opened again for the same person, nor while the screen holds its own", () => {
  openEventsSocketEarly(tab);
  openEventsSocketEarly(tab);
  expect(StandIn.made).toHaveLength(1);
  takeEarlySocket();
  const release = holdingEventsSocket();
  openEventsSocketEarly(tab);
  expect(StandIn.made).toHaveLength(1);
  release();
  openEventsSocketEarly(tab);
  expect(StandIn.made).toHaveLength(2);
});
