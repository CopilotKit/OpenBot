import { afterAll, beforeAll, describe, expect, jest, test } from "bun:test";
import { watchArtifactEvents } from "./events";

/**
 * An open artifact's socket when it can't be opened. A browser never tells a page why a handshake
 * failed, so the viewer asks the address as a plain request (`probe`) and stops for good when the
 * answer says asking again is no use; otherwise it asks again, each time later, and stops after a
 * few failed handshakes in a row until the artifact is opened again.
 *
 * OpenBot Desktop's window, which the server's socket did not sign in, opened it again and again on
 * OpenBot Cloud. Through a real server that refuses every upgrade and a real WebSocket client.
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
/** Settled by the next handshake of the latest watch to reach the server. */
let reached: (() => void) | undefined;
const nextHandshake = () =>
  new Promise<void>((resolve) => {
    reached = resolve;
  });

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === watched) {
        handshakes.push(performance.now() - began);
        reached?.();
      }
      return new Response("Not found", { status: 404 });
    },
  });
});

afterAll(() => {
  server.stop(true);
});

function watch(
  probeStatus: number | null,
  options: { maxFailedHandshakes?: number } = {},
) {
  handshakes = [];
  began = performance.now();
  watches += 1;
  watched = `/api/v2/organizations/o/artifacts/a${watches}/events`;
  let probes = 0;
  const stop = watchArtifactEvents({
    url: `ws://127.0.0.1:${server.port}${watched}`,
    probe: async () => {
      probes += 1;
      return probeStatus;
    },
    onOpen: () => {
      throw new Error("The socket never opens here.");
    },
    onChanged: () => {},
    onEnded: () => {},
    firstRetryMs: 20,
    maxRetryMs: 160,
    maxFailedHandshakes: options.maxFailedHandshakes ?? 5,
  });
  return { stop, probes: () => probes };
}

describe("an artifact's socket that can't be opened", () => {
  test("is asked again later each time, and not at all after the most failed handshakes in a row", async () => {
    const watching = watch(503, { maxFailedHandshakes: 5 });
    // 20 + 40 + 80 + 160 ms between the five, then nothing.
    await Bun.sleep(1200);
    expect(handshakes).toHaveLength(5);
    const gaps = handshakes.slice(1).map((at, i) => at - (handshakes[i] ?? 0));
    for (const [i, gap] of gaps.entries())
      expect(gap).toBeGreaterThanOrEqual([20, 40, 80, 160][i] ?? 0);
    expect(gaps[3] ?? 0).toBeGreaterThan(gaps[0] ?? 0);
    // A server that doesn't answer at all is asked again too, as one that is restarting.
    expect(watching.probes()).toBe(4);
    await Bun.sleep(600);
    expect(handshakes).toHaveLength(5);
    watching.stop();
  });

  test("stops at once when the address says the person may not open it, or that it isn't there", async () => {
    for (const status of [401, 403, 404]) {
      const watching = watch(status);
      await Bun.sleep(400);
      expect(handshakes).toHaveLength(1);
      expect(watching.probes()).toBe(1);
      watching.stop();
    }
  });

  test("is asked again, from the start, when the artifact is opened again", async () => {
    const first = watch(null, { maxFailedHandshakes: 3 });
    await Bun.sleep(600);
    expect(handshakes).toHaveLength(3);
    first.stop();
    const again = watch(null, { maxFailedHandshakes: 3 });
    await Bun.sleep(600);
    expect(handshakes).toHaveLength(3);
    again.stop();
  });

  test("the first try of a new watch is at once, not after any wait", async () => {
    // With the clock held still no wait can come due, so a first try on a timer would never come
    // and this test would meet its own limit.
    jest.useFakeTimers();
    try {
      const arrived = nextHandshake();
      const watching = watch(null, { maxFailedHandshakes: 3 });
      await arrived;
      expect(handshakes).toHaveLength(1);
      watching.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  test("closing the artifact stops it asking", async () => {
    const watching = watch(503);
    await Bun.sleep(30);
    watching.stop();
    const seen = handshakes.length;
    await Bun.sleep(400);
    expect(handshakes.length).toBe(seen);
  });
});
