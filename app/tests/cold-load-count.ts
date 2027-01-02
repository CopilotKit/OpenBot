import { afterEach, beforeAll, jest } from "bun:test";
import { CHANNEL_ID, type coldLoadScene } from "./cold-load-scene";
import { conversationPath } from "./conversations-api";

/**
 * A BOT'S CHAT OPENED COLD, COUNTED THE SAME HOWEVER LOADED THE MACHINE.
 *
 * FOUND (2 Jan 2027): the cold-load guard read 75 against its 74 on a loaded machine. The extra was a
 * read of who has the Bot's computer, asked again on a pace spread at random, and the load was taken
 * as over at the first of a row of fixed windows with nothing asked, so one more or one fewer fell
 * inside depending on the draw and where the windows fell. And the events socket was a real one, live
 * when the network and the machine let it: later than the sign-in gate waits, and its first opening
 * reads again what the page had read. So a count here:
 * - draws each random wait at the same place, the top of its spread (`Math.random` at 0, as
 *   requests-per-minute.test.tsx draws it), so it is the most there can be;
 * - takes the load as over once a whole {@link QUIET_MS} has passed since its last request, wherever
 *   the page's timers fall;
 * - stands in for the events socket in this process, live at the moment the test says: at once,
 *   before any timer (the gate's wait among them) can run, or only once the page's first read of the
 *   conversation has gone.
 */

/**
 * How long the page must ask nothing before its load is over: past every jittered re-read, a socket's
 * resync among them (at most 3 s after it opens).
 */
export const QUIET_MS = 4_000;

/** When the events socket goes live: "now", before any timer can run; "late", after the page's first read. */
export type GoesLive = "now" | "late";

/** The conversation events socket's stand-in: live when the test says, in this process, never on a network. */
class EventsSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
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
  private listeners = new Map<string, Set<(event: Event) => void>>();
  constructor(readonly url: string) {}
  goLive() {
    if (this.readyState !== 0) return;
    this.readyState = 1;
    this.fire("open", new Event("open"));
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
  fire(type: "open" | "close", event: Event) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
    (this as unknown as Record<string, ((event: Event) => void) | null>)[
      `on${type}`
    ]?.(event);
  }
  send() {}
  close() {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    queueMicrotask(() =>
      this.fire(
        "close",
        new CloseEvent("close", { code: 1000, wasClean: true }),
      ),
    );
  }
}

/**
 * The events socket stood in, going live as `goesLive` says. The scene's `answer` calls this one's: it
 * sees the page's first read of the conversation. Called after `coldLoadScene`, so the socket it
 * stands beside (the gateway's) is the one the scene routes.
 */
export function eventsSocketStandIn(goesLive: GoesLive) {
  let made = 0;
  let waiting: EventsSocket | undefined;
  beforeAll(() => {
    // Every other socket (the gateway's) as the scene routes it.
    const Routed = globalThis.WebSocket;
    class Either {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      constructor(address: string | URL, protocols?: string | string[]) {
        if (!String(address).includes("/conversation-events"))
          // biome-ignore lint/correctness/noConstructorReturn: a socket of either kind, as the address asks.
          return new Routed(address, protocols);
        made += 1;
        const socket = new EventsSocket(String(address));
        // A microtask runs before every timer: the gate's wait can't run out first.
        if (goesLive === "now") queueMicrotask(() => socket.goLive());
        else waiting ??= socket;
        // biome-ignore lint/correctness/noConstructorReturn: a socket of either kind, as the address asks.
        return socket;
      }
    }
    globalThis.WebSocket = Either as unknown as typeof WebSocket;
  });
  afterEach(() => {
    waiting = undefined;
  });
  return {
    /** How many events sockets the page opened. */
    made: () => made,
    /** For the scene: the page's first read of the conversation lets a late socket go live. */
    answer(method: string, url: URL): Response | undefined {
      if (method === "GET" && url.pathname === conversationPath(CHANNEL_ID)) {
        const late = waiting;
        waiting = undefined;
        if (late) queueMicrotask(() => late.goLive());
      }
      return undefined;
    },
  };
}

/**
 * Open the chat cold and let it run until a whole quiet spell has passed since its last request; how
 * many it sent. Over `pin`, or with COLD_LOAD_TRACE=1, every request and how many times it was sent.
 */
export async function countColdLoad(
  scene: ReturnType<typeof coldLoadScene>,
  pin: number,
): Promise<number> {
  // Each wait drawn at the top of its spread: the count is the most there can be.
  const draw = jest.spyOn(Math, "random").mockReturnValue(0);
  try {
    await scene.openCold();
    const trace = process.env.COLD_LOAD_TRACE === "1";
    // How long the chat took to show its last reply, said when tracing: measured, never bounded.
    if (trace) console.log(`first content ${Math.round(scene.since())} ms`);
    // A load that never goes quiet is the test's own time limit's.
    for (;;) {
      const quietFor = scene.since() - (scene.asked().at(-1)?.at ?? 0);
      if (quietFor >= QUIET_MS) break;
      await scene.sleep(QUIET_MS - quietFor);
    }
    scene.trace();
    const sent = scene.asked().length;
    // Over, the list, so a red run says which request is new.
    if (sent > pin || trace) {
      for (const [request, count] of [...scene.byRequest()].sort())
        console.log(`${count} ${request}`);
      console.log(`sent ${sent}`);
    }
    return sent;
  } finally {
    draw.mockRestore();
  }
}
