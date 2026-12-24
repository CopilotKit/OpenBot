import "@/lib/trusted-types";
import { QueryObserver } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { installAppErrorReporting } from "@/lib/error-reporting";
import { queryClient } from "@/query-client";

/**
 * Reads cancelled on purpose, and a request the page gave up on itself, in a real page, for
 * app-error-reporting-browser.test.ts to bundle. Everything here is the app's own: its query client,
 * its `client`, its error reporting. Only the read is made up.
 *
 * The read asks two things of the server with the signal TanStack Query gives it, and waits for one
 * after the other: when the read is cancelled, the second is rejected with nobody waiting on it, as
 * a read that leaves one of its requests unhandled is. The test's server answers the first round and
 * holds every later one, so a later read is still in flight when it is cancelled:
 *
 * 1. As a Bot's Setup page does after a save: the read is asked again while it is already being asked
 *    again (`refetchQueries` cancels the read in flight first).
 * 2. As closing a screen does: the last one watching the read stops watching it while it is asked.
 * 3. Then one error that says the reads are done.
 * 4. A request the page itself gives up on (its own AbortController, not a read's), left unhandled.
 * 5. Then one last error that says the page is done.
 */

installAppErrorReporting();

/** Every rejection nobody handled, by name, for the test to see the reads were really cancelled. */
const unhandled: string[] = [];
(window as unknown as { unhandled: string[] }).unhandled = unhandled;
window.addEventListener("unhandledrejection", (event) => {
  unhandled.push(String((event.reason as { name?: unknown } | null)?.name));
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let round = 0;
const read = new QueryObserver(queryClient, {
  queryKey: ["cancelled-read-fixture"],
  queryFn: async ({ signal }) => {
    round += 1;
    const names = client(`/api/v2/fixture/names?round=${round}`, { signal });
    await client(`/api/v2/fixture/items?round=${round}`, { signal });
    await names;
    return round;
  },
  retry: false,
});

/** Each in a task of its own, so each reaches the window as an error nobody caught. */
function throwSoon(message: string) {
  setTimeout(() => {
    throw new Error(message);
  }, 0);
}

window.addEventListener("load", async () => {
  const stop = read.subscribe(() => undefined);
  // The first round is answered: the read has something to show, as a Setup page does.
  while (read.getCurrentResult().data === undefined) await pause(10);
  // Asked again (held), then asked again while that is in flight: the one in flight is cancelled.
  void queryClient.refetchQueries({ queryKey: ["cancelled-read-fixture"] });
  await pause(150);
  void queryClient.refetchQueries({ queryKey: ["cancelled-read-fixture"] });
  await pause(150);
  // The screen closes while the read is asked: the read is cancelled.
  stop();
  await pause(300);
  throwSoon("the reads are done");
  await pause(100);
  // The page gives up on a request of its own, and nobody handles it.
  const own = new AbortController();
  void client("/api/v2/fixture/own", { signal: own.signal });
  await pause(150);
  own.abort();
  await pause(300);
  throwSoon("the page is done");
});
