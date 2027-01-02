import { afterAll, afterEach, beforeAll, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { AllRoutinesView } from "@/components/planning/all-routines-view";
import { BotRail } from "@/components/redesign-shell/bot-rail/bot-rail";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import { SidePanelProvider } from "@/components/redesign-shell/side-panel/side-panel";
import { SubthreadList } from "@/components/redesign-shell/subthread-list/subthread-list";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { refreshRoster } from "@/lib/channels/roster-head";
import { useDeploymentCapabilities } from "@/lib/deployment/capabilities-read";
import {
  askWhetherOpenBotAnswers,
  deploymentCapabilitiesQueryOptions,
  redesignQueryOptions,
} from "@/lib/deployment/queries";
import { waitAfterFailure } from "@/lib/failure-wait";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { failedReadWaitMs, queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { deploymentBody } from "./admin-settings-api";
import { answerBotAttention, answerBotsList, attentionOf } from "./bots-api";
import {
  CONVERSATIONS_PATH,
  ORGANIZATION_PATH,
  problemBody,
  TASKS_PATH,
} from "./conversations-api";
import { CHECK_INS_PATH, GOALS_PATH, ROUTINES_PATH } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A FAILED READ STAYS FAILED UNTIL ITS RETRY IS DUE. The Routines list waits for the coordinator's
 * state before it draws (lib/chief-of-staff/coordinator.ts `useListedBot`), so it never draws the
 * coordinator's Bot and then takes it away. SEEN ON THE 1.5 TIP: with that read failing (a 500, a 404,
 * or no connection), the list never drew, and the page asked the server again about every 10 ms, the
 * coordinator, who is signed in and the check-in pause among them, thousands of times in a few
 * seconds. A read TanStack Query asks again with nothing to show goes back to `pending`, so a gate that
 * reads `isPending` as "not ready" closed again and took down what it had drawn; what it drew next
 * asked the failed read again as it mounted.
 *
 * Drawn for real, through the app's one query client, against a stand-in at the API's addresses that
 * answers as the server does, except the reads a case fails, on a fake clock. Over half a minute, a
 * failed read is asked no more often than the retry policy plans for it (query-client.ts: a failure
 * once more after a wait, a 404 never), and a read that was answered is asked once.
 */

const originalFetch = globalThis.fetch;
const NativeResponse = globalThis.Response;
const HERE = ORGANIZATION_PATH.split("/").at(-1) as string;
const DEPLOYMENT = `${ORGANIZATION_PATH}/deployment`;
const CHIEF_OF_STAFF = `${ME_PATH}/chief-of-staff`;
/** How long the page is left open, counted. */
const WINDOW_MS = 30_000;

const SALES = "bot_sales";
const now = Date.parse("2026-12-31T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

/** A routine, as listRoutines answers it. */
const ROUTINE = {
  id: "rt_sales",
  botId: SALES,
  title: "Quarterly pipeline review",
  schedule: "Every weekday at 8:30 AM",
  cron: "30 8 * * 1-5",
  timezone: "America/Los_Angeles",
  instruction: "Quarterly pipeline review",
  conversation: {
    id: "conv_rt_sales",
    name: "Quarterly pipeline review",
    title: "Quarterly pipeline review",
    gone: false,
    started: true,
  },
  enabled: true,
  nextRunAt: ago(-600),
  lastRun: null,
  goalId: null,
  createdAt: ago(3000),
};

/** Sales's proactive check, as listCheckIns answers it. */
const CHECK_IN = {
  id: "check_sales",
  botId: SALES,
  conversationId: "own_sales",
  subject: "",
  focus: "",
  sourceLink: null,
  enabled: true,
  intervalMinutes: 240,
  followsChiefOfStaff: false,
  nextRunAt: ago(-60),
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  lastRun: null,
  createdAt: ago(3000),
  updatedAt: ago(3000),
};

/** A subthread of Sales's, as listConversations answers it. */
const SUBTHREAD = {
  id: "sales_news",
  name: "Sales",
  botIds: [SALES],
  threadId: "sales_news_t",
  active: true,
  lastMessageAt: ago(5),
  summary: "Check the latest news in my industry",
  opening: null,
  lastMessage: "Done.",
  lastMessageBotId: SALES,
  lastMessagePersonId: null,
  createdAt: ago(5),
  pinned: false,
  pinRank: null,
  archivedAt: null,
  driver: "person" as const,
  lastReadAt: ago(5),
  canRename: true,
  task: false,
  work: [],
};

/** The server as it answers the Routines list, or undefined for an address it doesn't serve. */
function answer(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): Response | undefined {
  const url = new URL(String(input), "http://127.0.0.1:53114");
  const method = (init?.method ?? "GET").toUpperCase();
  if (url.pathname === ME_PATH)
    return meResponse({
      user: { id: "riley", role: "user", email: "riley@example.test" },
    });
  if (url.pathname === CHIEF_OF_STAFF)
    return NativeResponse.json({ chiefOfStaff: null, off: null });
  const bots = answerBotsList(input, init, {
    visible: [{ id: SALES, name: "Sales", avatarSeed: "sales" }],
  });
  if (bots) return bots;
  const attention = answerBotAttention(input, init, {
    bots: [attentionOf(SALES, "Sales")],
  });
  if (attention) return attention;
  if (method === "GET" && url.pathname === CONVERSATIONS_PATH)
    return NativeResponse.json({
      conversations: [SUBTHREAD],
      nextCursor: null,
    });
  if (method === "GET" && url.pathname === TASKS_PATH)
    return NativeResponse.json({ tasks: [], nextCursor: null });
  // The rail in the person's own order: Sales.
  if (method === "GET" && url.pathname === `${ORGANIZATION_PATH}/bot-order`)
    return NativeResponse.json({
      entries: [
        { kind: "bot", bot: { botId: SALES, pinned: false, placed: true } },
      ],
    });
  if (method === "GET" && url.pathname === ROUTINES_PATH)
    return NativeResponse.json({ routines: [ROUTINE], nextCursor: null });
  if (method === "GET" && url.pathname === CHECK_INS_PATH)
    return NativeResponse.json({
      checkIns: [CHECK_IN],
      allowed: true,
      nextCursor: null,
    });
  if (method === "GET" && url.pathname === GOALS_PATH)
    return NativeResponse.json({ goals: [], nextCursor: null });
  return undefined;
}

type Failure = {
  name: string;
  fail: () => Promise<Response>;
  /** How many times the retry policy asks one failed read, at most, in the window. */
  planned: number;
};

/**
 * The soonest OpenBot is asked whether it answers once a request got no answer: half the first
 * check's wait, the rest drawn at random (lib/desktop/connection-lost.ts `FIRST_CHECK_MS`, 5 s, with
 * `equalJitter`). When it answers, every failed read on screen is asked again (`refetchOnReconnect`).
 */
const SOONEST_CHECK_MS = 2_500;

const failed = (status: number, code: string) => () =>
  Promise.resolve(
    new NativeResponse(
      JSON.stringify(problemBody(status, "Something went wrong.", code)),
      { status, headers: { "content-type": "application/problem+json" } },
    ),
  );

/**
 * How often the backoff plan asks a read that keeps failing, in the window: once as it is first
 * asked, then once each time a failure is old enough to be asked again (query-client.ts
 * `failedReadWaitMs`, doubling), each ask with its one retry (`retry: 1`).
 */
function backoffPlan(): number {
  let asks = 0;
  for (let at = 0; at < WINDOW_MS; ) {
    asks += 1;
    at += failedReadWaitMs(asks);
  }
  return asks * 2;
}

const noAnswer = () => Promise.reject(new TypeError("Failed to fetch"));

const FAILURES: Failure[] = [
  // Asked, then once more after a wait (query-client.ts `retry: 1`).
  { name: "500", fail: failed(500, "INTERNAL"), planned: 2 },
  // Not found is an answer: asked once.
  { name: "404", fail: failed(404, "NOT_FOUND"), planned: 1 },
];

type Case = Failure & { reads: string; fails: (path: string) => boolean };

const CASES: Case[] = [
  /*
   * Which reads fail: the gate's own (as seen on the tip), or every one the page makes, the
   * deployment's included (its design answer kept from before, as a returning person has it).
   */
  ...[
    {
      reads: "the coordinator's read",
      fails: (path: string) => path === CHIEF_OF_STAFF,
    },
    { reads: "every read", fails: () => true },
  ].flatMap((failing) =>
    FAILURES.map((failure) => ({ ...failing, ...failure })),
  ),
  /*
   * One read gets no answer at all (blocked at the network) while every other is answered: OpenBot
   * answers its own check, so it is a failed read like any other, asked as the backoff plans.
   * SEEN ON STAGING: it was taken for OpenBot being away, and asked again in bursts every few
   * seconds, each time the check cleared the line and the read brought it back.
   */
  {
    reads: "the coordinator's read",
    fails: (path) => path === CHIEF_OF_STAFF,
    name: "no answer",
    fail: noAnswer,
    planned: backoffPlan(),
  },
  /*
   * Nothing is answered: the connection line shows and reads wait for OpenBot, which is asked now
   * and then; each time it answers, the failed reads are asked again, once each.
   */
  {
    reads: "every read",
    fails: () => true,
    name: "no answer",
    fail: noAnswer,
    planned: 1 + Math.ceil(WINDOW_MS / SOONEST_CHECK_MS),
  },
];

/** Each request the page made, by address and query, and whether it was failed. */
let asked = new Map<string, { times: number; failed: boolean }>();

function serve(failure: Failure, fails: (path: string) => boolean) {
  asked = new Map();
  // The page is the new design's, as the person's browser kept it.
  queryClient.setQueryData(redesignQueryOptions().queryKey, true);
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://127.0.0.1:53114");
    const failing = fails(url.pathname);
    const key = `${(init?.method ?? "GET").toUpperCase()} ${url.pathname}${url.search}`;
    const served =
      url.pathname === DEPLOYMENT
        ? NativeResponse.json({
            ...deploymentBody(),
            redesign: true,
            personalOrder: true,
            sharedConversations: true,
          })
        : answer(input, init);
    asked.set(key, {
      times: (asked.get(key)?.times ?? 0) + 1,
      /*
       * An address the stand-in doesn't serve is refused 404, a failed read like any other. The
       * deployment is also how OpenBot is asked whether it answers, on the same schedule.
       */
      failed: failing || served === undefined || url.pathname === DEPLOYMENT,
    });
    if (failing) return failure.fail();
    return Promise.resolve(
      served ??
        new NativeResponse(
          JSON.stringify(problemBody(404, "Not served here.", "NOT_FOUND")),
          {
            status: 404,
            headers: { "content-type": "application/problem+json" },
          },
        ),
    );
  }) as typeof fetch;
}

let originalOrganization: string | undefined;

/**
 * happy-dom lays nothing out, so the subthread list's virtual rows would draw none: its scroller gets
 * the size a desktop window gives it (the design's 310px column, 900px high), as in
 * coordinator-in-no-list.test.tsx.
 */
function sizeTheList(): () => void {
  const proto = HTMLElement.prototype;
  const saved = {
    offsetHeight: Object.getOwnPropertyDescriptor(proto, "offsetHeight"),
    offsetWidth: Object.getOwnPropertyDescriptor(proto, "offsetWidth"),
  };
  const sized = (name: "offsetHeight" | "offsetWidth", size: number) => {
    const own = saved[name];
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: HTMLElement) {
        if (this.id === "topicList") return size;
        return own?.get?.call(this) ?? 0;
      },
    });
  };
  sized("offsetHeight", 900);
  sized("offsetWidth", 310);
  return () => {
    for (const [name, own] of Object.entries(saved))
      if (own) Object.defineProperty(proto, name, own);
      else Reflect.deleteProperty(proto, name);
  };
}
let unsize = () => {};

/** The browser saying it is offline, or back online, as a real one does: its flag, then its event. */
function browserOnline(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:53114/" });
  unsize = sizeTheList();
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(HERE);
});

afterEach(async () => {
  cleanup();
  jest.useRealTimers();
  // Online again, and OpenBot answering, for the next case: nothing held from this one.
  serve(FAILURES[0], () => false);
  browserOnline(true);
  await askWhetherOpenBotAnswers();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  await settleReactWork();
});

afterAll(async () => {
  unsize();
  setCurrentOrganization(originalOrganization);
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

/** Let `ms` of the clock go by, answering every request as it comes due. */
async function pass(ms: number) {
  const step = 50;
  for (let elapsed = 0; elapsed < ms; elapsed += step)
    await act(async () => {
      jest.advanceTimersByTime(Math.min(step, ms - elapsed));
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    });
}

function drawAt(path: string, page: () => ReactNode) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: createRootRoute({ component: page }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test.each(CASES)(
  "the Routines list, $reads failing ($name): each read is asked no more than its retries plan",
  async ({ fail, fails, planned, name }) => {
    jest.useFakeTimers();
    // Each retry's wait is drawn at random; drawn at its shortest, so the counts are the most there can be.
    const draw = jest.spyOn(Math, "random").mockReturnValue(0);
    try {
      serve({ name, fail, planned }, fails);
      drawAt("/", () => (
        <ShellProvider>
          <SidePanelProvider>
            <AllRoutinesView chat={null} />
          </SidePanelProvider>
        </ShellProvider>
      ));
      await pass(WINDOW_MS);
      const over = [...asked]
        .filter(([, read]) => read.times > (read.failed ? planned : 1))
        .map(([key, read]) => `${key} asked ${read.times} times`);
      expect(over).toEqual([]);
      // The page asked for something, so the count above counted something.
      expect(asked.size).toBeGreaterThan(0);
    } finally {
      draw.mockRestore();
    }
  },
  60_000,
);

/** The Bot rail, the Subthreads list and the Routines list, under the connection line, as Home draws them. */
function drawLists() {
  drawAt("/", () => (
    <ShellProvider>
      <SidePanelProvider>
        <ConnectionBanner />
        <BotRail />
        <SubthreadList />
        <AllRoutinesView chat={null} />
      </SidePanelProvider>
    </ShellProvider>
  ));
}

/** What is missing from the three lists, or said over them: none, while they stay drawn. */
function listsMissing(): string[] {
  // The page as it is now: `screen` is bound before happy-dom is registered.
  const page = within(document.body);
  const missing: string[] = [];
  const rail = page.queryByRole("navigation", { name: "Bots" });
  if (!rail || !within(rail).queryByRole("link", { name: "Sales" }))
    missing.push("the Bot rail's Sales");
  if (!page.queryByText(SUBTHREAD.summary))
    missing.push("the Subthreads list's row");
  if (page.queryAllByText(ROUTINE.title).length === 0)
    missing.push("the Routines list's row");
  return missing;
}

const connectionLine = () =>
  within(document.body).queryByRole("complementary", { name: "Connection" });

/*
 * ONE READ WITH NO ANSWER IS NOT OPENBOT BEING AWAY (lib/desktop/reachability.ts `noteNoAnswer`).
 * SEEN ON STAGING: with only the coordinator's read blocked at the network, the app said it was
 * offline, emptied the Bot rail, the Subthreads and the Routines lists, and asked that read again
 * in bursts every few seconds. Watched each second of half a minute: no line, the lists drawn.
 */
test("one read with no answer while every other is answered: no connection line, and every list stays drawn", async () => {
  jest.useFakeTimers();
  const draw = jest.spyOn(Math, "random").mockReturnValue(0);
  try {
    serve(
      { name: "no answer", fail: noAnswer, planned: backoffPlan() },
      (path) => path === CHIEF_OF_STAFF,
    );
    drawLists();
    const seen: string[] = [];
    for (let second = 1; second <= WINDOW_MS / 1_000; second++) {
      await pass(1_000);
      // The first second draws them; from then on, each second.
      const missing = second < 2 ? [] : listsMissing();
      if (connectionLine()) seen.push(`${second}s: the connection line`);
      for (const one of missing) seen.push(`${second}s: no ${one}`);
    }
    expect(seen).toEqual([]);
    const coordinator = [...asked]
      .filter(([key]) => key.startsWith(`GET ${CHIEF_OF_STAFF}`))
      .reduce((sum, [, read]) => sum + read.times, 0);
    expect(coordinator).toBeGreaterThan(0);
    expect(coordinator).toBeLessThanOrEqual(backoffPlan());
  } finally {
    draw.mockRestore();
  }
}, 60_000);

/*
 * Really offline, the browser says so: nothing is asked for as long as it lasts (TanStack Query's
 * networkMode `online` pauses every read, and what reads past it waits too), the line says why,
 * and every list keeps what it drew.
 */
test("the browser offline for half a minute: nothing is asked, and every list stays drawn", async () => {
  jest.useFakeTimers();
  const draw = jest.spyOn(Math, "random").mockReturnValue(0);
  try {
    let offline = false;
    serve({ name: "offline", fail: noAnswer, planned: 0 }, () => offline);
    drawLists();
    // The sidebar's roster held too, as Settings and today's design hold it.
    void queryClient.prefetchInfiniteQuery(channelListQueryOptions());
    await pass(3_000);
    expect(listsMissing()).toEqual([]);
    expect(
      queryClient.getQueryData(channelListQueryOptions().queryKey),
    ).toBeDefined();
    offline = true;
    await act(async () => browserOnline(false));
    asked = new Map();
    // The conversation socket's word that the roster changed, as it came while offline on staging.
    await act(() => refreshRoster(queryClient));
    await pass(WINDOW_MS);
    expect([...asked.keys()]).toEqual([]);
    expect(connectionLine()).not.toBeNull();
    expect(listsMissing()).toEqual([]);
  } finally {
    draw.mockRestore();
  }
}, 60_000);

/*
 * What the server can do is asked again by itself after a failure, each wait twice the last
 * (lib/deployment/capabilities-read.ts). Asked again, the failed read was `pending` for a moment, and
 * that was taken for an answer: the count of failures went back to none and every wait was the first,
 * so it was asked about every second for as long as it failed.
 */
test("what the server can do, failing: asked again only as each doubled wait comes due", async () => {
  jest.useFakeTimers();
  const draw = jest.spyOn(Math, "random").mockReturnValue(0);
  try {
    serve(
      { name: "500", fail: failed(500, "INTERNAL"), planned: 0 },
      (path) => path === DEPLOYMENT,
    );
    function Capabilities() {
      useDeploymentCapabilities();
      return null;
    }
    drawAt("/", () => <Capabilities />);
    await pass(WINDOW_MS);
    const error = queryClient.getQueryState(
      deploymentCapabilitiesQueryOptions().queryKey,
    )?.error;
    // The tries the policy plans in the window: the first at 0, then one as each doubled wait ends.
    let planned = 0;
    for (let at = 0; at < WINDOW_MS; planned++) {
      // capabilities-read.ts `FIRST_WAIT_MS`.
      const wait = waitAfterFailure(error, planned + 1, 1_000, 0);
      if (wait === null) break;
      at += wait;
    }
    const times = [...asked]
      .filter(([key]) => key.startsWith(`GET ${DEPLOYMENT}`))
      .reduce((sum, [, read]) => sum + read.times, 0);
    expect(error).toBeTruthy();
    expect(times).toBeGreaterThan(1);
    // Each try reads the deployment, which is asked once more after a failure (query-client.ts `retry: 1`).
    expect(times).toBeLessThanOrEqual(planned * 2);
  } finally {
    draw.mockRestore();
  }
}, 60_000);
