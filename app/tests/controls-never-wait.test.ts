import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type FetchQueryOptions,
  MutationObserver,
} from "@tanstack/react-query";
import { agentQueryOptions } from "@/lib/agents/queries";
import { decideApproval } from "@/lib/approvals";
import { setChannelBusy } from "@/lib/channels/mutations";
import { channelQueryOptions } from "@/lib/channels/queries";
import { ACTIONS_AT_ONCE, REQUESTS_AT_ONCE, tryClient } from "@/lib/client";
import { stopCarriedTurn } from "@/lib/copilot/carried-turn";
import {
  createSubthreadMutationOptions,
  handBackMutationOptions,
  openMainChatNow,
  takeOverMutationOptions,
} from "@/lib/main-chat/mutations";
import { askedIn } from "@/lib/request-lanes";
import { stopTaskMutationOptions } from "@/lib/tasks/mutations";
import { fetchForAPress, queryClient } from "@/query-client";

/**
 * WHAT THE PERSON PRESSES NEVER WAITS BEHIND READS. The page sends only `REQUESTS_AT_ONCE` reads at
 * once, and a screen opening asks for about 35, so a Stop, a send, a Take over or an Allow pressed
 * while it loads used to wait, first in first out, behind every read asked before it: seconds on a
 * slow server before the press left the page. The person's writes and controls have places of their
 * own (`ACTIONS_AT_ONCE`, lib/request-lanes.ts) and go out at once, while every read still waits its
 * turn within the reads' places.
 *
 * Through the app's one query client, its real read factories, its real write factories and its
 * client, to a stand-in server that answers only when told, so what is in flight at each moment is
 * seen. No read is answered before the press is checked: it goes out while every read is held.
 */

const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;

const ORGANIZATION = "/api/v2/organizations/default";

type Held = { path: string; method: string; answer: () => void };

/** A server that answers only when told to, and keeps the order it was reached in. */
function holdingServer() {
  const held: Held[] = [];
  const reached: { path: string; method: string }[] = [];
  globalThis.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = new URL(String(input), "http://openbot.invalid").pathname;
      const method = (init?.method ?? "GET").toUpperCase();
      reached.push({ path, method });
      return new Promise<Response>((resolve) => {
        held.push({
          path,
          method,
          // What is in it doesn't matter here: only when each request went out.
          answer: () =>
            resolve(NativeResponse.json({ entries: [] }, { status: 200 })),
        });
      });
    },
    { preconnect: () => undefined },
  );
  return {
    held,
    reached,
    /** Whether a request went out, by its method and path. */
    wentOut: (method: string, path: string) =>
      reached.some((one) => one.method === method && one.path === path),
    /** Answer what is held now whose request `which` picks, and let the next ones go out. */
    async answer(which: (one: Held) => boolean = () => true) {
      for (const request of held.filter(which)) {
        held.splice(held.indexOf(request), 1);
        request.answer();
      }
      await settle();
    },
  };
}

async function settle() {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
}

/** A read asked as a screen asks it: through the app's client, once, its failure kept to itself. */
function ask(options: object) {
  void queryClient
    .fetchQuery({ ...(options as FetchQueryOptions), retry: false })
    .catch(() => undefined);
}

/** A screen opening: more reads than the page sends at once, each answered only when told. */
function openAScreen() {
  for (let index = 0; index < REQUESTS_AT_ONCE + 8; index += 1)
    ask(channelQueryOptions(`channel_loading_${index}`));
}

/** A press, as a button presses it: its mutation, through the app's query client. */
function press<Variables>(options: object, variables: Variables) {
  void new MutationObserver(queryClient, options as never)
    .mutate(variables as never)
    .catch(() => undefined);
}

const reads = (one: Held) => one.method === "GET";

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(async () => {
  globalThis.fetch = originalFetch;
  queryClient.clear();
});
afterAll(() => GlobalRegistrator.unregister());

/**
 * Each control a person presses while a screen loads, with the request it must send at once. Stop in a
 * task and in a chat, send (the main chat's open and a new subthread), Take over, Hand back, Allow.
 */
const CONTROLS: {
  name: string;
  method: string;
  path: string;
  press: () => void;
}[] = [
  {
    name: "Stop on a task",
    method: "POST",
    path: `${ORGANIZATION}/tasks/task_working/stop`,
    press: () => press(stopTaskMutationOptions(queryClient), "task_working"),
  },
  {
    name: "Stop in a chat",
    method: "POST",
    path: "/api/copilotkit/agent/bot_open/stop/thread_open",
    press: () =>
      void stopCarriedTurn("bot_open", "thread_open").catch(() => undefined),
  },
  {
    name: "send: the Bot's main chat",
    method: "POST",
    path: `${ORGANIZATION}/bots/bot_open/main-conversation`,
    press: () =>
      void openMainChatNow(queryClient, "bot_open").catch(() => undefined),
  },
  {
    name: "send: a new subthread",
    method: "POST",
    path: `${ORGANIZATION}/conversations/channel_main/subthreads`,
    press: () =>
      press(createSubthreadMutationOptions(queryClient), {
        mainId: "channel_main",
      }),
  },
  {
    name: "Take over",
    method: "POST",
    path: `${ORGANIZATION}/conversations/channel_sub/take-over`,
    press: () =>
      press(takeOverMutationOptions(queryClient), {
        conversationId: "channel_sub",
        expectedRun: 3,
      }),
  },
  {
    name: "Hand back",
    method: "POST",
    path: `${ORGANIZATION}/conversations/channel_sub/hand-back`,
    press: () =>
      press(handBackMutationOptions(queryClient), {
        conversationId: "channel_sub",
        expectedRun: 3,
      }),
  },
  {
    name: "Allow",
    method: "POST",
    path: `${ORGANIZATION}/people/me/approvals/approval_waiting/decide`,
    press: () =>
      void decideApproval("approval_waiting", "allow_once").catch(
        () => undefined,
      ),
  },
];

for (const control of CONTROLS)
  test(`${control.name} goes out at once while a screen's reads fill every place`, async () => {
    const server = holdingServer();
    openAScreen();
    await settle();
    // Every place is held by a read the server hasn't answered, and more reads wait their turn.
    expect(server.held.filter(reads)).toHaveLength(REQUESTS_AT_ONCE);

    control.press();
    await settle();
    // The press left the page, with no read answered yet.
    expect(server.wentOut(control.method, control.path)).toBe(true);
    expect(server.held.filter(reads)).toHaveLength(REQUESTS_AT_ONCE);

    for (let round = 0; round < 50 && server.held.length > 0; round += 1)
      await server.answer();
  });

test("the reads keep their limit while a press is in flight, and a press never takes a read's place", async () => {
  const server = holdingServer();
  openAScreen();
  await settle();
  press(stopTaskMutationOptions(queryClient), "task_working");
  await settle();
  // One read answered: its place goes to the next read, never more reads than the reads' places.
  const first = server.held.find(reads);
  await server.answer((one) => one === first);
  expect(server.held.filter(reads)).toHaveLength(REQUESTS_AT_ONCE);
  expect(
    server.wentOut("POST", `${ORGANIZATION}/tasks/task_working/stop`),
  ).toBe(true);
  for (let round = 0; round < 50 && server.held.length > 0; round += 1) {
    expect(server.held.filter(reads).length).toBeLessThanOrEqual(
      REQUESTS_AT_ONCE,
    );
    await server.answer();
  }
});

test("presses have places of their own, and one more waits for a press, never for a read", async () => {
  const server = holdingServer();
  openAScreen();
  await settle();
  const stops = Array.from(
    { length: ACTIONS_AT_ONCE + 1 },
    (_, index) => `task_${index}`,
  );
  for (const id of stops) press(stopTaskMutationOptions(queryClient), id);
  await settle();
  const writes = (one: Held) => one.method !== "GET";
  // As many presses in flight as their places; the one more waits.
  expect(server.held.filter(writes)).toHaveLength(ACTIONS_AT_ONCE);
  // A read answered frees a read's place, not a press's.
  const read = server.held.find(reads);
  await server.answer((one) => one === read);
  expect(server.held.filter(writes)).toHaveLength(ACTIONS_AT_ONCE);
  // A press answered: the one waiting goes.
  const pressed = server.held.find(writes);
  await server.answer((one) => one === pressed);
  expect(
    server.wentOut("POST", `${ORGANIZATION}/tasks/${stops.at(-1)}/stop`),
  ).toBe(true);
  for (let round = 0; round < 50 && server.held.length > 0; round += 1)
    await server.answer();
});

/*
 * SEEN ON A RELOAD (2 Jan 2027): a product event's POST got no answer for a minute. A report the app
 * sends by itself is never in a press's place, however it is sent, so one that hangs never holds a Stop.
 */
test("the app's own reports that hang never take a press's place", async () => {
  const server = holdingServer();
  // Sent with no lane said, as a report sent after an `await` is: the path alone puts it in `later`.
  for (let index = 0; index < ACTIONS_AT_ONCE + 1; index += 1)
    void tryClient(`${ORGANIZATION}/product-events`, {
      method: "POST",
      body: {},
    }).catch(() => undefined);
  void tryClient("/api/v2/people/me/app-opens", {
    method: "POST",
    body: {},
  }).catch(() => undefined);
  await settle();
  // Nothing is asked of the screen, so they are out, and none of them is answered.
  const hung = server.held.length;
  expect(hung).toBeGreaterThan(0);

  press(stopTaskMutationOptions(queryClient), "task_working");
  await settle();
  expect(
    server.wentOut("POST", `${ORGANIZATION}/tasks/task_working/stop`),
  ).toBe(true);
  for (let round = 0; round < 50 && server.held.length > 0; round += 1)
    await server.answer();
});

/*
 * A READ A PRESS WAITS ON (the facts a run is sent with, say) is a read, but the person is waiting on
 * it as on the press: fetched for the press (`fetchForAPress`), it rides the press's places.
 */
test("a read a press waits on, and the press's own writes, go out while every page read hangs", async () => {
  const server = holdingServer();
  openAScreen();
  await settle();
  expect(server.held.filter(reads)).toHaveLength(REQUESTS_AT_ONCE);

  // The send: the busy signal and a read it waits on, not known yet.
  void setChannelBusy({ channelId: "channel_open", busy: true });
  void fetchForAPress(queryClient, agentQueryOptions("bot_facts")).catch(
    () => undefined,
  );
  await settle();
  expect(
    server.wentOut(
      "POST",
      `${ORGANIZATION}/conversations/channel_open/signal-busy`,
    ),
  ).toBe(true);
  expect(server.wentOut("GET", `${ORGANIZATION}/bots/bot_facts`)).toBe(true);
  // No page read was answered, and none went out in the press's places.
  expect(
    server.held
      .filter(reads)
      .filter((one) => one.path !== `${ORGANIZATION}/bots/bot_facts`),
  ).toHaveLength(REQUESTS_AT_ONCE);
  for (let round = 0; round < 50 && server.held.length > 0; round += 1)
    await server.answer();
});

test("a read the screen asked, still waiting its turn, goes out once a press waits on it, asked once", async () => {
  const server = holdingServer();
  openAScreen();
  await settle();
  const last = `${ORGANIZATION}/conversations/channel_loading_${REQUESTS_AT_ONCE + 7}`;
  expect(server.wentOut("GET", last)).toBe(false);

  void fetchForAPress(
    queryClient,
    channelQueryOptions(`channel_loading_${REQUESTS_AT_ONCE + 7}`),
  ).catch(() => undefined);
  await settle();
  expect(server.reached.filter((one) => one.path === last)).toHaveLength(1);
  for (let round = 0; round < 50 && server.held.length > 0; round += 1)
    await server.answer();
  // Still asked once: the press took the screen's fetch, it didn't ask again.
  expect(server.reached.filter((one) => one.path === last)).toHaveLength(1);
});

test("a write that can wait (the app's own reports) still waits for the screen's reads", async () => {
  const server = holdingServer();
  openAScreen();
  await settle();
  // Sent as the app's own reports are (lib/product-telemetry.ts): asked in the `later` lane.
  void askedIn("later", () =>
    tryClient(`${ORGANIZATION}/product-events`, { method: "POST", body: {} }),
  ).catch(() => undefined);
  await settle();
  expect(server.wentOut("POST", `${ORGANIZATION}/product-events`)).toBe(false);
  for (let round = 0; round < 50 && server.held.length > 0; round += 1)
    await server.answer();
  expect(server.wentOut("POST", `${ORGANIZATION}/product-events`)).toBe(true);
});
