import { expect, test } from "bun:test";
import { countColdLoad, eventsSocketStandIn } from "./cold-load-count";
import { CHANNEL_ID, coldLoadScene } from "./cold-load-scene";
import { conversationPath } from "./conversations-api";

/*
 * THE COLD LOAD'S FALLBACK, COUNTED: THE EVENTS SOCKET LIVE ONLY AFTER THE PAGE READ.
 *
 * The sign-in gate waits a moment for the events socket before it lets the page read
 * (lib/channels/early-socket.ts). Slower than that, or refused, and the page reads anyway; once the
 * socket is live, its first opening reads again what was asked before it (lib/live/resync.ts): the
 * conversations and their lists, once, in the later lane. This is that load, the socket going live
 * only once the page's first read of the conversation has gone, counted as cold-load-requests.test.tsx
 * counts the load where it is live in time (cold-load-count.ts), so a change that reads more again, or
 * reads again more than once, goes red here.
 *
 * Run with COLD_LOAD_TRACE=1 to list every request and how many times it was sent.
 */

/**
 * What the load sends with the socket late: the load's own 75 (cold-load-requests.test.tsx), and the
 * first opening's re-read of the one thing asked before it was live, the conversation. The lists are
 * asked after, so they are not read again.
 */
const COLD_LOAD_REQUESTS_SOCKET_LATE = 76;

const scene = coldLoadScene({
  eventsSocket: true,
  answer: (method, url) => socket.answer(method, url),
});
const socket = eventsSocketStandIn("late");

test("with the events socket live only after the page read, the first opening reads again once, and no more", async () => {
  const sent = await countColdLoad(scene, COLD_LOAD_REQUESTS_SOCKET_LATE);
  // One socket, the gate's, taken over by the screen, though it went live late.
  expect(socket.made()).toBe(1);
  // The conversation, asked before the socket was live: read as the page drew it, and once again.
  expect(
    scene.readsOf(
      new RegExp(`${conversationPath(CHANNEL_ID)}$`),
      (query) => [...query.keys()].length === 0,
    ),
  ).toBe(2);
  expect(sent).toBeLessThanOrEqual(COLD_LOAD_REQUESTS_SOCKET_LATE);
}, 60_000);
