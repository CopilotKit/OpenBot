import { expect, test } from "bun:test";
import { countColdLoad, eventsSocketStandIn } from "./cold-load-count";
import { CHANNEL_ID, coldLoadScene } from "./cold-load-scene";
import { conversationPath } from "./conversations-api";

/*
 * EVERY REQUEST A BOT'S CHAT OPENED COLD SENDS, AT MOST {@link COLD_LOAD_REQUESTS}.
 *
 * FOUND IN COLD LOADS MEASURED IN CHROMIUM AND WEBKIT (1 Jan 2027): two tabs of a Bot's chat sent 150
 * requests, then 154, then 168 a few merges later, with nothing new on screen. Each merge's new read
 * was small, and no test counted the whole. So the whole load is counted here, through the app as it
 * ships (cold-load-scene.tsx), its socket open and every timer let run out, and a merge that adds a
 * request to it goes red here, with the list to say which. A read something off screen wants is
 * asked after what the screen shows (the `later` lane) or when it is opened; either way, sent during
 * the load, it is counted.
 *
 * Counted the same however loaded the machine (cold-load-count.ts): each random wait drawn at one
 * place, the load over a whole quiet spell after its last request, and the events socket live at once,
 * before the sign-in gate's wait can run out. A socket live only after the page read is a case of its
 * own (cold-load-requests-socket-late.test.tsx).
 *
 * One tab: the app's reads go through one query client and one request limiter per page, which a test
 * process holds once. Two tabs send two of these, and in the recordings one more between them.
 *
 * Run with COLD_LOAD_TRACE=1 to list every request and how many times it was sent.
 */

/**
 * What this load sent from the app whose two tabs sent 154 above: 79. Then 78, the conversation's
 * newest page read once rather than twice (channel-chat.tsx, the opening's read). It sends 74 now: the
 * events socket is live before the page's first reads (lib/channels/early-socket.ts), so its first
 * opening reads none of them again. One more since: the computer's status, read once (`getComputer`), which
 * the Computer button's In use dot shows, so a chat opened while a run already uses the computer says so
 * (components/computer/use-computer-in-use.ts). Read again only on the server's `computers` hint.
 */
const COLD_LOAD_REQUESTS = 75;

const scene = coldLoadScene({
  eventsSocket: true,
  answer: (method, url) => socket.answer(method, url),
});
const socket = eventsSocketStandIn("now");

test("a Bot's chat opened cold sends no more requests than it did", async () => {
  const sent = await countColdLoad(scene, COLD_LOAD_REQUESTS);
  // One socket, the gate's, taken over by the screen, live before the page read: nothing read again.
  expect(socket.made()).toBe(1);
  expect(
    scene.readsOf(
      new RegExp(`${conversationPath(CHANNEL_ID)}$`),
      (query) => [...query.keys()].length === 0,
    ),
  ).toBe(1);
  expect(sent).toBeLessThanOrEqual(COLD_LOAD_REQUESTS);
}, 60_000);
