import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { FetchQueryOptions } from "@tanstack/react-query";
import {
  channelListQueryOptions,
  channelQueryOptions,
} from "@/lib/channels/queries";
import { freeEveryPlace } from "@/lib/client";
import { countTabsForTests } from "@/lib/tab-share";
import { queryClient } from "@/query-client";

/**
 * ONE READ BUDGET FOR THE BROWSER, NOT A FIXED FEW PER TAB. OpenBot Cloud answers one person 12
 * requests at once on each server. Each tab used to hold 4 reads of its own, in case others were open,
 * so a tab alone read its screen 4 at a time, and on a cold load the list of chats on the left waited
 * seconds behind the open chat's reads (seen on a quiet account: only the open chat listed at +3 s, all
 * 29 chats at +5 to +8 s). The tabs now split 8 between them by which are in use (lib/tab-share.ts), and
 * the list of chats, on every screen, goes ahead of the screen's own reads.
 *
 * Through the app's one query client, its real read factories and its client, to a stand-in server
 * that answers only when told, so what is in flight at each moment is seen. The tabs open are set as
 * this tab would count them (the Web Locks API is not in the test's page); how it counts them is
 * tab-share.test.ts.
 */

const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;
const ORGANIZATION = "/api/v2/organizations/default";

type Held = { path: string; method: string; answer: () => void };

function holdingServer() {
  const held: Held[] = [];
  const reached: string[] = [];
  globalThis.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = new URL(String(input), "http://openbot.invalid").pathname;
      reached.push(path);
      return new Promise<Response>((resolve) => {
        held.push({
          path,
          method: (init?.method ?? "GET").toUpperCase(),
          answer: () =>
            resolve(
              NativeResponse.json(
                { conversations: [], nextCursor: null },
                { status: 200 },
              ),
            ),
        });
      });
    },
    { preconnect: () => undefined },
  );
  return {
    held,
    reached,
    async answer(which: (one: Held) => boolean = () => true) {
      for (const request of held.filter(which)) {
        held.splice(held.indexOf(request), 1);
        request.answer();
      }
      await settle();
    },
    async answerAll() {
      for (let round = 0; round < 50 && held.length > 0; round += 1)
        await this.answer();
    },
  };
}

async function settle() {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
}

function ask(options: object) {
  void queryClient
    .fetchQuery({ ...(options as FetchQueryOptions), retry: false })
    .catch(() => undefined);
}

/** A screen opening: many reads, more than any tab's share. */
function openAScreen(reads = 14) {
  for (let index = 0; index < reads; index += 1)
    ask(channelQueryOptions(`channel_loading_${index}`));
}

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(() => {
  globalThis.fetch = originalFetch;
  queryClient.clear();
  freeEveryPlace();
});
afterAll(() => GlobalRegistrator.unregister());

test("a tab alone reads with the whole budget", async () => {
  countTabsForTests({ visible: 1, hidden: 0, mine: "visible" });
  const server = holdingServer();
  openAScreen();
  await settle();
  expect(server.held).toHaveLength(8);
  await server.answerAll();
});

test("the tab in use beside two hidden ones reads 6, and gives its share back when hidden", async () => {
  countTabsForTests({ visible: 1, hidden: 2, mine: "visible" });
  const server = holdingServer();
  openAScreen(20);
  await settle();
  expect(server.held).toHaveLength(6);

  // The person switches to another tab: this one is hidden among three.
  countTabsForTests({ visible: 1, hidden: 3, mine: "hidden" });
  await server.answer();
  // What it had in flight was answered; now it reads no more than the hidden tabs' few.
  expect(server.held.length).toBeGreaterThan(0);
  expect(server.held.length).toBeLessThanOrEqual(2);

  // Shown again, alone: the rest goes out with the whole budget.
  countTabsForTests({ visible: 1, hidden: 0, mine: "visible" });
  await settle();
  expect(server.held).toHaveLength(8);
  await server.answerAll();
});

test("a hidden tab among many still reads, and the one in use keeps 6", async () => {
  // Seven hidden tabs and the one in use.
  countTabsForTests({ visible: 1, hidden: 7, mine: "visible" });
  const server = holdingServer();
  openAScreen();
  await settle();
  expect(server.held).toHaveLength(6);
  await server.answerAll();

  countTabsForTests({ visible: 1, hidden: 7, mine: "hidden" });
  const hidden = holdingServer();
  openAScreen();
  await settle();
  // Never none: what a background tab shows (a count of what waits) still comes in.
  expect(hidden.held.length).toBeGreaterThanOrEqual(1);
  expect(hidden.held.length).toBeLessThanOrEqual(2);
  await hidden.answerAll();
});

test("on a cold load, the list of chats goes out while the open chat's reads fill every place", async () => {
  countTabsForTests({ visible: 1, hidden: 0, mine: "visible" });
  const server = holdingServer();
  // The open chat's screen asks for its reads first, more than a tab's share.
  openAScreen(20);
  // Then the list of chats on the left.
  void queryClient
    .fetchInfiniteQuery({ ...channelListQueryOptions(), retry: false })
    .catch(() => undefined);
  await settle();
  // Every place is held by the open chat's reads, and more of them wait.
  expect(server.reached).not.toContain(`${ORGANIZATION}/conversations`);
  // The first of them answered: the place it frees goes to the list, ahead of those asked before it.
  const first = server.held[0];
  await server.answer((one) => one === first);
  expect(server.reached).toContain(`${ORGANIZATION}/conversations`);
  await server.answerAll();
});
