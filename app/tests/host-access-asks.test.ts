/**
 * A Bot's new ask for a folder shows at once on a screen that draws what OpenBot Desktop is still
 * asking (the Bot's folders in its settings, the Computers page), while the rest of the app reads
 * folder access only slowly.
 *
 * FOUND IN REVIEW (1 Jan 2027): folder access went from a read every two seconds to one every fifteen
 * while nothing waited, to keep a page from sending 30 requests a minute for nothing; a Bot's new ask
 * then showed on the screen listing it up to fifteen seconds late. The server sends no live word of a
 * new ask, so the read is how it arrives.
 *
 * The app's own query client and the generated client, under a fake clock, to a stand-in at the
 * API's address that holds no ask until the Bot makes one.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { focusManager, QueryObserver } from "@tanstack/react-query";
import {
  type HostAccessPendingOperation,
  hostAccessQueryOptions,
  IDLE_MS,
  MOVING_MS,
} from "@/lib/computers/host-access";
import { queryClient } from "@/query-client";
import { queryClock } from "./query-clock";

const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;
const HOST_ACCESS_PATH = "/api/v2/organizations/default/people/me/host-access";

let pending: HostAccessPendingOperation[] = [];
let reads = 0;
let clock: ReturnType<typeof queryClock> | undefined;

beforeAll(() => {
  GlobalRegistrator.register();
  // The page is in front of the person: TanStack Query polls only a page that is.
  focusManager.setFocused(true);
});
afterEach(() => {
  clock?.stop();
  clock = undefined;
  globalThis.fetch = originalFetch;
  queryClient.clear();
});
afterAll(() => {
  focusManager.setFocused(undefined);
  GlobalRegistrator.unregister();
});

function serve() {
  pending = [];
  reads = 0;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://openbot.test").pathname;
    if (path !== HOST_ACCESS_PATH)
      return Promise.resolve(new NativeResponse(null, { status: 404 }));
    reads += 1;
    return Promise.resolve(
      NativeResponse.json({
        connected: true,
        desktop: true,
        grants: [],
        pending,
      }),
    );
  }) as typeof fetch;
}

/** Let `ms` of TanStack's clock go by, answering every request as it comes due. */
async function pass(ms: number) {
  clock ??= queryClock();
  await clock.pass(ms);
}

const botAsks = (): HostAccessPendingOperation => ({
  operationId: "op_choose",
  kind: "choose_folder",
  botId: "bot_ops",
});

test("a screen listing what OpenBot Desktop is asking shows a Bot's new ask within a couple of seconds", async () => {
  clock = queryClock();
  serve();
  const listing = new QueryObserver(
    queryClient,
    hostAccessQueryOptions({ showsAsks: true }),
  );
  const stop = listing.subscribe(() => {});
  await pass(500);
  expect(listing.getCurrentResult().data?.pending).toEqual([]);

  // The Bot asks for a folder.
  pending = [botAsks()];
  await pass(MOVING_MS + 500);
  expect(listing.getCurrentResult().data?.pending).toEqual([botAsks()]);
  stop();
});

test("where no screen lists the asks, folder access is read only slowly", async () => {
  clock = queryClock();
  serve();
  const holding = new QueryObserver(queryClient, hostAccessQueryOptions());
  const stop = holding.subscribe(() => {});
  await pass(60_000);
  // Once as it opens, then once every fifteen seconds: no more than a handful a minute.
  expect(reads).toBeLessThanOrEqual(Math.ceil(60_000 / IDLE_MS) + 1);
  stop();
});
