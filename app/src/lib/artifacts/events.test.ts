import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { watchArtifactEvents } from "./events";

/**
 * An open artifact's socket when it can't be opened. A browser never tells a page why a handshake
 * failed, so the viewer asks the address as a plain request (`probe`) and stops for good when the
 * answer says asking again is no use; otherwise it asks again, each time later, and stops after a
 * few failed handshakes in a row until the artifact is opened again.
 *
 * OpenBot Desktop's window, which the server's socket did not sign in, opened it again and again on
 * OpenBot Cloud. Through a real server that refuses every upgrade and a real WebSocket client.
 *
 * WAITED ON WHAT HAPPENS, NOT ON A CLOCK. Each test waits until the server has had the handshakes it
 * is about (`until`), however long a loaded runner takes to send them, and counts the sockets the
 * viewer made itself (`made`), which it makes at once and never after it is stopped. A fixed sleep
 * then a count of what had reached the server failed on CI's runners: a handshake made just before
 * the stop reached the server just after it, and read as one asked after closing.
 */

let server: ReturnType<typeof Bun.serve>;
/** When each handshake of the latest watch reached the server, in milliseconds since it began. */
let handshakes: number[] = [];
let began = 0;
/**
 * Each watch asks for an artifact of its own, so a handshake an earlier watch (or an earlier test)
 * still had on its way is never counted as this one's.
 */
let watches = 0;
let watched = "";
/** The sockets the viewer made for the latest watch, counted as it makes them. */
let made = 0;

const RealWebSocket = globalThis.WebSocket;
/** The platform's WebSocket, counting each one made for the watched address. */
class CountedWebSocket extends RealWebSocket {
  constructor(url: string | URL, protocols?: string | string[]) {
    super(url, protocols);
    if (new URL(String(url)).pathname === watched) made += 1;
    happened();
  }
}

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === watched)
        handshakes.push(performance.now() - began);
      happened();
      return new Response("Not found", { status: 404 });
    },
  });
  globalThis.WebSocket = CountedWebSocket as typeof WebSocket;
});

afterAll(() => {
  globalThis.WebSocket = RealWebSocket;
  server.stop(true);
});

/** Who is waiting for the next handshake, socket or probe. */
let waiting: (() => void)[] = [];
/** A handshake reached the server, the viewer made a socket, or it probed: whoever waits looks again. */
function happened() {
  const woken = waiting;
  waiting = [];
  for (const wake of woken) wake();
}

/**
 * Waits until `done` holds, looking again each time something happens rather than on a clock; a
 * test that never gets there meets its own timeout.
 */
async function until(done: () => boolean) {
  while (!done())
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
    });
}

/**
 * Long enough for a retry the viewer should not make to have been made: past its longest wait
 * (`maxRetryMs` below), with room to spare.
 */
const NOTHING_MORE_MS = 400;

function watch(
  probeStatus: number | null,
  options: { maxFailedHandshakes?: number; retryAfterMs?: number } = {},
) {
  handshakes = [];
  made = 0;
  began = performance.now();
  watches += 1;
  watched = `/api/v2/organizations/o/artifacts/a${watches}/events`;
  let probes = 0;
  const stop = watchArtifactEvents({
    url: `ws://127.0.0.1:${server.port}${watched}`,
    probe: async () => {
      probes += 1;
      happened();
      return probeStatus === null
        ? null
        : { status: probeStatus, retryAfterMs: options.retryAfterMs };
    },
    onOpen: () => {
      throw new Error("The socket never opens here.");
    },
    onChanged: () => {},
    onEnded: () => {},
    firstRetryMs: 20,
    maxRetryMs: 160,
    maxFailedHandshakes: options.maxFailedHandshakes ?? 5,
    // Every wait drawn at the top of its ceiling, so the gaps below are the same every run.
    random: () => 1,
  });
  return { stop, probes: () => probes };
}

describe("an artifact's socket that can't be opened", () => {
  test("is asked again later each time, and not at all after the most failed handshakes in a row", async () => {
    const watching = watch(503, { maxFailedHandshakes: 5 });
    await until(() => handshakes.length === 5);
    // 20 + 40 + 80 + 160 ms between the five, at the least.
    const gaps = handshakes.slice(1).map((at, i) => at - (handshakes[i] ?? 0));
    for (const [i, gap] of gaps.entries())
      expect(gap).toBeGreaterThanOrEqual([20, 40, 80, 160][i] ?? 0);
    expect(gaps[3] ?? 0).toBeGreaterThan(gaps[0] ?? 0);
    // A server that doesn't answer at all is asked again too, as one that is restarting.
    expect(watching.probes()).toBe(4);
    // Then nothing: no sixth socket, and no sixth handshake at the server.
    await Bun.sleep(NOTHING_MORE_MS);
    expect(made).toBe(5);
    expect(handshakes).toHaveLength(5);
    watching.stop();
  }, 15_000);

  test("stops at once when the address says the person may not open it, or that it isn't there", async () => {
    for (const status of [401, 403, 404]) {
      const watching = watch(status);
      await until(() => handshakes.length === 1 && watching.probes() === 1);
      await Bun.sleep(NOTHING_MORE_MS);
      expect(made).toBe(1);
      expect(handshakes).toHaveLength(1);
      expect(watching.probes()).toBe(1);
      watching.stop();
    }
  }, 15_000);

  test("refused 429, it waits each Retry-After and never gives up on it", async () => {
    // More handshakes than it may fail in a row, each refused 429 ("not now").
    const watching = watch(429, { maxFailedHandshakes: 3, retryAfterMs: 100 });
    await until(() => handshakes.length === 5);
    // Never sooner than the 100 ms the refusal asked, though its own wait begins at 20 ms.
    const gaps = handshakes.slice(1).map((at, i) => at - (handshakes[i] ?? 0));
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(100);
    watching.stop();
  }, 15_000);

  test("is asked again, from the start, when the artifact is opened again", async () => {
    const first = watch(null, { maxFailedHandshakes: 3 });
    await until(() => handshakes.length === 3);
    first.stop();
    const again = watch(null, { maxFailedHandshakes: 3 });
    // The first try of the new watch is at once, not after the old one's longest wait.
    expect(made).toBe(1);
    await until(() => handshakes.length === 3);
    await Bun.sleep(NOTHING_MORE_MS);
    expect(made).toBe(3);
    again.stop();
  }, 15_000);

  test("closing the artifact stops it asking", async () => {
    const watching = watch(503);
    // Closed just after it asked again: the second socket is made, its handshake on its way.
    await until(() => made === 2);
    watching.stop();
    // Nothing more is made, and the server is asked no more than what was made before the close:
    // the second handshake reaches it or not, whichever way the close caught it.
    await Bun.sleep(NOTHING_MORE_MS);
    expect(made).toBe(2);
    expect(handshakes.length).toBeLessThanOrEqual(2);
  }, 15_000);
});
