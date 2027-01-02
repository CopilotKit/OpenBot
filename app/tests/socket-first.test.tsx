import { beforeAll, expect, test } from "bun:test";
import { waitFor, within } from "@testing-library/react";
import { EVENTS_SOCKET_WAIT_MS } from "@/lib/channels/early-socket";
import { RESYNC_SPREAD_MS } from "@/lib/live/resync";
import { CHANNEL, CHANNEL_ID, coldLoadScene } from "./cold-load-scene";
import {
  CONVERSATIONS_PATH,
  conversationOf,
  conversationPath,
} from "./conversations-api";

/*
 * THE CONVERSATION EVENTS SOCKET IS LIVE BEFORE THE PAGE'S FIRST READ, SO NOTHING SAID IN BETWEEN IS
 * MISSED, AND NOTHING IS READ AGAIN FOR IT.
 *
 * The server tells only the sockets live when something changes (api/asyncapi.yaml): it replays
 * nothing. The socket used to be opened by the screen, in the same commit as the page's first reads,
 * and went live a round trip later. A take over made after the conversation's own read was answered
 * and before the socket was live was never heard: the page offered Take over on a subthread the
 * person already drove until the socket's first opening read the conversation again.
 *
 * Now the sign-in gate opens the socket as soon as it knows who is signed in, and lets the page's
 * reads go once it is live, or after a short wait when it isn't (lib/channels/early-socket.ts).
 * Driven through the app as it ships (its route tree, sign-in gate, socket hook and query client,
 * cold-load-scene.tsx), with only fetch and the sockets stood in. The conversation events socket's
 * stand-in goes live a handshake after it is opened, as a real one does a round trip later, and the
 * server tells only the sockets live when it speaks.
 */

/**
 * How long the stand-in takes to go live: longer than the stand-in's reads take to answer, and
 * shorter than the gate's shortest wait (`EVENTS_SOCKET_WAIT_MS` / 2).
 */
const HANDSHAKE_MS = 150;

/** A handshake slower than the gate's longest wait, so the page's reads go before it is live. */
const LATE_HANDSHAKE_MS = EVENTS_SOCKET_WAIT_MS * 2;

/**
 * Past the latest a first opening could read again after going live: a resync's longest random wait
 * (`RESYNC_SPREAD_MS`), and then some.
 */
const PAST_FIRST_OPENING_MS = RESYNC_SPREAD_MS + EVENTS_SOCKET_WAIT_MS;

const MAIN = "main_cold";

/** Who drives the opened subthread, as the server has it. */
let driver = { driver: "bot", run: 6 };
/** Once the subthread's own read has been answered, the person takes it over in another tab. */
let takeOverAfterRead = false;

/** The Bot's chat opened cold is a subthread of its main chat, which its Bot drives. */
const subthread = () => ({
  ...conversationOf(CHANNEL),
  originConversationId: MAIN,
  main: false,
  driver: driver.driver,
  tookOver: driver.driver === "person",
  run: driver.run,
});

/** The conversation events socket's stand-in: live a handshake after it is opened, or never. */
class EventsSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static made: EventsSocket[] = [];
  /** Whether a socket opened from now on ever goes live. */
  static goesLive = true;
  /** How long a socket opened from now on takes to go live. */
  static handshakeMs = HANDSHAKE_MS;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 0;
  binaryType: BinaryType = "blob";
  bufferedAmount = 0;
  extensions = "";
  protocol = "";
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readonly url: string;
  /** When it was opened, and when it went live, on the scene's clock. */
  readonly madeAt: number;
  liveAt: number | undefined;
  private listeners = new Map<string, Set<(event: Event) => void>>();
  constructor(url: string | URL) {
    this.url = String(url);
    this.madeAt = scene.since();
    EventsSocket.made.push(this);
    if (EventsSocket.goesLive)
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.liveAt = scene.since();
        this.fire("open", new Event("open"));
      }, EventsSocket.handshakeMs);
  }
  addEventListener(type: string, listener: (event: Event) => void) {
    const all = this.listeners.get(type) ?? new Set();
    all.add(listener);
    this.listeners.set(type, all);
  }
  removeEventListener(type: string, listener: (event: Event) => void) {
    this.listeners.get(type)?.delete(listener);
  }
  /** What a real socket does: its listeners, then its handler property. */
  fire(type: "open" | "message" | "close", event: Event) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
    (this as unknown as Record<string, ((event: Event) => void) | null>)[
      `on${type}`
    ]?.(event);
  }
  send() {}
  close() {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    setTimeout(
      () =>
        this.fire(
          "close",
          new CloseEvent("close", { code: 1000, wasClean: true }),
        ),
      0,
    );
  }
}

/** The server telling every socket live now, and no other: it replays nothing. How many heard it. */
function say(frame: unknown): number {
  const live = EventsSocket.made.filter((socket) => socket.readyState === 1);
  for (const socket of live)
    socket.fire(
      "message",
      new MessageEvent("message", { data: JSON.stringify(frame) }),
    );
  return live.length;
}

/** How many sockets heard the take over, once it was made; undefined before. */
let heardTakeOver: number | undefined;

function takeOver() {
  driver = { driver: "person", run: 7 };
  heardTakeOver = say({
    channelId: CHANNEL_ID,
    organizationId: "default",
    lastMessage: null,
    lastMessageAt: null,
    lastMessageAgentId: null,
    driver: "person",
    run: 7,
  });
}

const scene = coldLoadScene({
  eventsSocket: true,
  // The new design's main chats and subthreads, with who drives each.
  offers: { mainConversations: true, listFilters: true },
  answer(method, url) {
    if (method !== "GET") return undefined;
    if (url.pathname === conversationPath(MAIN))
      return Response.json({
        conversation: {
          ...conversationOf(CHANNEL),
          id: MAIN,
          threadId: "thread_main_cold",
          main: true,
        },
      });
    if (url.pathname !== conversationPath(CHANNEL_ID)) return undefined;
    const answered = Response.json({ conversation: subthread() });
    // Made once the answer is on its way back: the read can't say so.
    if (takeOverAfterRead) {
      takeOverAfterRead = false;
      setTimeout(takeOver, 0);
    }
    return answered;
  },
});

beforeAll(() => {
  // Every other socket (the gateway's) as the scene routes it; the conversation events socket, stood in.
  const Routed = globalThis.WebSocket;
  class Either {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    constructor(address: string | URL, protocols?: string | string[]) {
      // biome-ignore lint/correctness/noConstructorReturn: a socket of either kind, as the address asks.
      return String(address).includes("/conversation-events")
        ? new EventsSocket(address)
        : new Routed(address, protocols);
    }
  }
  globalThis.WebSocket = Either as unknown as typeof WebSocket;
});

function fresh({
  goesLive,
  takesOver = false,
  handshakeMs = HANDSHAKE_MS,
}: {
  goesLive: boolean;
  takesOver?: boolean;
  handshakeMs?: number;
}) {
  EventsSocket.handshakeMs = handshakeMs;
  driver = { driver: "bot", run: 6 };
  heardTakeOver = undefined;
  takeOverAfterRead = takesOver;
  EventsSocket.made = [];
  EventsSocket.goesLive = goesLive;
}

/** The roster's reads: the conversation list itself, no filter. */
const rosterReads = () =>
  scene.readsOf(
    new RegExp(`${CONVERSATIONS_PATH}$`),
    (query) => [...query.keys()].length === 0,
  );

/** The subthread's own reads: what it is, who drives it. */
const conversationReads = () =>
  scene.readsOf(
    new RegExp(`${conversationPath(CHANNEL_ID)}$`),
    (query) => [...query.keys()].length === 0,
  );

test("a take over made after the conversation was read shows from the socket, with nothing read again for it", async () => {
  fresh({ goesLive: true, takesOver: true });
  const view = await scene.openCold();
  const page = within(view.container);
  await waitFor(() => expect(heardTakeOver).toBeDefined(), {
    timeout: 10_000,
  });
  // One socket, live when the take over was said: the server told it.
  expect(EventsSocket.made).toHaveLength(1);
  expect(heardTakeOver).toBe(1);
  // The person drives now: the message box where the driver bar and its Take over were, from the
  // frame alone.
  await waitFor(
    () => expect(page.queryByRole("button", { name: "Take over" })).toBeNull(),
    { timeout: 10_000 },
  );
  await page.findByRole("textbox", {}, { timeout: 10_000 });
  /*
   * Past every wait a first opening could read after: the conversation was read as the page drew it,
   * and once more for the frame itself (`driverChanged` reads who may hand back); the first opening
   * read nothing again, the roster among it.
   */
  await scene.sleep(PAST_FIRST_OPENING_MS);
  expect(conversationReads()).toBe(2);
  expect(rosterReads()).toBe(1);
}, 60_000);

test("a cold load's reads of what the socket keeps current start once the socket is live", async () => {
  fresh({ goesLive: true });
  const view = await scene.openCold();
  // The Bot drives it: Take over, as the server said.
  await within(view.container).findByRole(
    "button",
    { name: "Take over" },
    { timeout: 10_000 },
  );
  const socket = EventsSocket.made[0] as EventsSocket;
  expect(socket.liveAt).toBeDefined();
  const live = socket.liveAt as number;
  // Who is signed in and the gate's own questions come first; every read the socket feeds after.
  const fed = scene
    .asked()
    .filter((one) =>
      /\/(conversations|tasks|people\/me\/requests)(\/|$)/.test(one.path),
    );
  expect(fed.length).toBeGreaterThan(0);
  for (const one of fed) expect(one.at).toBeGreaterThanOrEqual(live);
  expect(scene.asked().some((one) => one.at < socket.madeAt)).toBe(true);
  // So its first opening read nothing again: the list and the conversation once each.
  await scene.sleep(PAST_FIRST_OPENING_MS);
  expect(conversationReads()).toBe(1);
  expect(rosterReads()).toBe(1);
}, 60_000);

test("a socket live only after the wait ran out: its first opening reads again what was asked before, once, later", async () => {
  fresh({ goesLive: true, handshakeMs: LATE_HANDSHAKE_MS });
  await scene.openCold();
  const socket = EventsSocket.made[0] as EventsSocket;
  await waitFor(() => expect(socket.liveAt).toBeDefined(), {
    timeout: 10_000,
  });
  // The page didn't wait for it: its first reads went before it was live.
  const first = scene
    .asked()
    .find((one) => one.path === conversationPath(CHANNEL_ID));
  expect(first?.at ?? Number.POSITIVE_INFINITY).toBeLessThan(
    socket.liveAt as number,
  );
  // Read again, once, after the socket was live, as resync reads the first opening's (lib/live/resync.ts).
  await scene.sleep(PAST_FIRST_OPENING_MS);
  expect(conversationReads()).toBe(2);
  const again = scene
    .asked()
    .filter((one) => one.path === conversationPath(CHANNEL_ID))
    .at(-1);
  expect(again?.at ?? 0).toBeGreaterThanOrEqual(socket.liveAt as number);
}, 60_000);

test("a socket that never goes live still lets the page load, its first reads after a bounded wait", async () => {
  fresh({ goesLive: false });
  const view = await scene.openCold();
  // The Bot's chat drew, its last reply on screen (`openCold`), with its socket never live.
  await within(view.container).findByRole(
    "button",
    { name: "Take over" },
    { timeout: 10_000 },
  );
  const socket = EventsSocket.made[0] as EventsSocket;
  expect(socket.liveAt).toBeUndefined();
  const first = scene
    .asked()
    .find((one) => one.path === conversationPath(CHANNEL_ID));
  expect(first).toBeDefined();
  // Waited at least the bound's shortest draw after the socket was opened, and then went anyway.
  expect((first?.at ?? 0) - socket.madeAt).toBeGreaterThanOrEqual(
    EVENTS_SOCKET_WAIT_MS / 2,
  );
}, 60_000);
