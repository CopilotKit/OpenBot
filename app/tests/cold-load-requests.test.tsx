import { expect, test } from "bun:test";
import { coldLoadScene } from "./cold-load-scene";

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
 * One tab: the app's reads go through one query client and one request limiter per page, which a test
 * process holds once. Two tabs send two of these, and in the recordings one more between them.
 *
 * Run with COLD_LOAD_TRACE=1 to list every request and how many times it was sent.
 */

/**
 * What this load sent from the app whose two tabs sent 154 above: 79. Then 78, the conversation's
 * newest page read once rather than twice (channel-chat.tsx, the opening's read). It sends 74 now: the
 * events socket is live before the page's first reads (lib/channels/early-socket.ts), so its first
 * opening reads none of them again.
 */
const COLD_LOAD_REQUESTS = 74;

/**
 * How long the page must ask nothing before its load is over: past every jittered re-read, a socket's
 * resync among them (at most 3 s after it opens).
 */
const QUIET_MS = 4_000;

const scene = coldLoadScene({ eventsSocket: true });

test("a Bot's chat opened cold sends no more requests than it did", async () => {
  await scene.openCold();
  // How long the chat took to show its last reply, said when tracing: measured, never bounded.
  if (process.env.COLD_LOAD_TRACE === "1")
    console.log(`first content ${Math.round(scene.since())} ms`);
  // Over once a whole quiet spell passes with nothing asked; a load that never goes quiet is the
  // test's own time limit's.
  let seen = -1;
  while (scene.asked().length !== seen) {
    seen = scene.asked().length;
    await scene.sleep(QUIET_MS);
  }
  scene.trace();
  const sent = scene.asked().length;
  // Over, the list, so a red run says which request is new.
  if (sent > COLD_LOAD_REQUESTS || process.env.COLD_LOAD_TRACE === "1") {
    for (const [request, count] of [...scene.byRequest()].sort())
      console.log(`${count} ${request}`);
    console.log(`sent ${sent}`);
  }
  expect(sent).toBeLessThanOrEqual(COLD_LOAD_REQUESTS);
}, 60_000);
