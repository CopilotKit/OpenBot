import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  environmentManager,
  QueryClient,
  QueryClientProvider,
  type TimeoutCallback,
  timeoutManager,
  useQuery,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { RoutineRuns } from "@/components/routines/routine-runs";
import { approvalQueueOptions } from "@/lib/approvals";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { groupKeys } from "@/lib/groups";
import { parseDataChanged, readsFor } from "@/lib/live/apply-hints";
import { HINT_KINDS, noteKindsSent } from "@/lib/live/hinted";
import { onSharedLive, type SharedLiveFrame } from "@/lib/live/shared-live";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import type { RoutineRecord, RoutineRunRecord } from "@/lib/routines/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * THE WEB APP READS AGAIN ON THE SERVER'S WORD, NOT ON A TIMER.
 *
 * The server says on the conversation events socket what changed (`dataChanged`), and the app used to
 * ignore it and poll: a routine's whole run history every five seconds, the approval inbox's seven
 * lists every ten, and so on, about 120 requests a minute from an idle tab. Driven here through the
 * real socket hook, the real query factories and the real screens, against an account that has been
 * running a while: a routine that runs every five minutes, a month of it (8,640 runs).
 */

const ORG = "default";
const BASE = `/api/v2/organizations/${ORG}`;
const RUNS = 8_640;

/** The browser's socket, held so the test can speak as the server. */
class ServerSocket extends EventTarget implements WebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static opened: ServerSocket[] = [];
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  binaryType: BinaryType = "blob";
  bufferedAmount = 0;
  extensions = "";
  protocol = "";
  readyState: WebSocket["readyState"] = 1;
  onclose: WebSocket["onclose"] = null;
  onerror: WebSocket["onerror"] = null;
  onmessage: WebSocket["onmessage"] = null;
  onopen: WebSocket["onopen"] = null;
  readonly url: string;
  constructor(url: string | URL) {
    super();
    this.url = String(url);
    ServerSocket.opened.push(this);
  }
  close() {}
  send() {}
  /** One frame from the server. */
  say(frame: unknown) {
    this.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(frame) }),
    );
  }
}

/** Query intervals by id, never run by the clock: a test asserts which exist. */
const intervals = new Map<
  number,
  { callback: TimeoutCallback; delay: number }
>();
let nextInterval = 1;

const run = (at: number): RoutineRunRecord =>
  ({
    id: `run-${at}`,
    routineId: "r1",
    status: "succeeded",
    source: "schedule",
    startedAt: new Date(Date.UTC(2026, 10, 1) - at * 300_000).toISOString(),
    finishedAt: null,
    error: null,
  }) as unknown as RoutineRunRecord;

/** What the server holds: a month of runs, newest first, and what the person waits on. */
const server = {
  runs: Array.from({ length: RUNS }, (_, at) => run(at)),
  sends: [...HINT_KINDS] as string[],
};

/** Every request the page made, by path and query. */
let requests: string[] = [];
const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;
let originalWebSocket: typeof WebSocket;
let originalOrganization: string | undefined;
type Globals = { WebSocket: typeof WebSocket };
const globals = globalThis as unknown as Globals;

const serve = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input), "http://127.0.0.1:3010");
  requests.push(`${url.pathname}${url.search}`);
  if (url.pathname === `${BASE}/deployment`)
    return NativeResponse.json({
      edition: "team",
      localEvaluation: false,
      generativeUi: true,
      selfHostBanner: false,
      transcription: false,
      voice: false,
      durableHistory: true,
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      builtInBots: true,
      isolatedBots: false,
      botComputers: true,
      dataChanged: server.sends,
    });
  if (url.pathname === `${BASE}/routines/r1/runs`) {
    const limit = Number(url.searchParams.get("limit") ?? 100);
    const from = Number(url.searchParams.get("cursor") ?? 0);
    const runs = server.runs.slice(from, from + limit);
    const next = from + limit < server.runs.length ? from + limit : null;
    return NativeResponse.json({
      runs,
      nextCursor: next === null ? null : String(next),
    });
  }
  if (url.pathname === `${BASE}/people/me/approvals`)
    return NativeResponse.json({ approvals: [], nextCursor: null });
  if (url.pathname === `${BASE}/people/me/questions`)
    return NativeResponse.json({ questions: [], nextCursor: null });
  return NativeResponse.json({ error: "not served" }, { status: 404 });
}) as unknown as typeof fetch;

let wasServer = true;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010" });
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = ServerSocket;
  globalThis.fetch = serve;
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(ORG);
  wasServer = environmentManager.isServer();
  environmentManager.setIsServer(() => false);
  timeoutManager.setTimeoutProvider({
    setTimeout: (callback, delay) =>
      setTimeout(callback, delay) as unknown as number,
    clearTimeout: (id) => clearTimeout(id as number),
    setInterval: (callback, delay) => {
      const id = nextInterval++;
      intervals.set(id, { callback, delay });
      return id;
    },
    clearInterval: (id) => {
      intervals.delete(id as number);
    },
  });
});
afterEach(() => {
  cleanup();
  noteKindsSent([]);
});
afterAll(async () => {
  await settleReactWork();
  timeoutManager.setTimeoutProvider({
    setTimeout: (callback, delay) =>
      setTimeout(callback, delay) as unknown as number,
    clearTimeout: (id) => clearTimeout(id as number),
    setInterval: (callback, delay) =>
      setInterval(callback, delay) as unknown as number,
    clearInterval: (id) => clearInterval(id as number),
  });
  environmentManager.setIsServer(() => wasServer);
  globalThis.fetch = originalFetch;
  globals.WebSocket = originalWebSocket;
  setCurrentOrganization(originalOrganization);
  GlobalRegistrator.unregister();
});

const routine = {
  id: "r1",
  conversation: { id: "c1", name: null, title: "Daily", gone: false },
} as unknown as RoutineRecord;

/** How many approval cards are drawn now: a conversation draws more as the person scrolls back. */
let cardCount = 0;
let cardsChanged = () => {};
function showCards(count: number) {
  cardCount = count;
  cardsChanged();
}

/** Approval cards, as many as a long conversation draws, each reading the queue. */
function Cards() {
  const [count, setCount] = useState(cardCount);
  cardsChanged = () => setCount(cardCount);
  return (
    <>
      {Array.from({ length: count }, (_, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed cards
        <Card key={at} />
      ))}
    </>
  );
}
function Card() {
  useQuery(approvalQueueOptions());
  return null;
}

function Page() {
  useChannelEvents();
  return (
    <>
      <RoutineRuns routine={routine} />
      <Cards />
    </>
  );
}

async function draw() {
  requests = [];
  ServerSocket.opened = [];
  cardCount = 0;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createRouter({
    routeTree: createRootRoute({ component: Page }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(ServerSocket.opened).toHaveLength(1));
  const socket = ServerSocket.opened[0] as ServerSocket;
  act(() => socket.onopen?.(new Event("open")));
  await waitFor(() => expect(view.getAllByRole("listitem").length).toBe(21));
  await act(settleReactWork);
  return { view, socket, queryClient };
}

const runReads = () =>
  requests.filter((request) => request.startsWith(`${BASE}/routines/r1/runs`));

test("the socket asks for the hints", async () => {
  await draw();
  const socket = ServerSocket.opened[0] as ServerSocket;
  expect(
    new URL(socket.url).searchParams.get("capabilities")?.split(" "),
  ).toContain("data-changed");
});

test("a month of runs is read one page at a time, polls nothing, and a run the server announces reaches the screen", async () => {
  const { view, socket } = await draw();
  // The newest page only, never the 432 pages behind it.
  expect(runReads()).toEqual([`${BASE}/routines/r1/runs?limit=20`]);
  // The server sends every kind, so nothing on this page polls.
  await waitFor(() => expect([...intervals.values()]).toEqual([]));

  // A run starts on the server: a hint about another organization reads nothing...
  server.runs = [
    { ...run(-1), id: "run-new", status: "running" } as RoutineRunRecord,
    ...server.runs,
  ];
  act(() =>
    socket.say({ changed: ["routines"], organizationId: "org_elsewhere" }),
  );
  // ...nor one about something this page doesn't show...
  act(() => socket.say({ changed: ["memory"], organizationId: ORG }));
  await act(settleReactWork);
  expect(runReads()).toHaveLength(1);
  expect(view.queryByText(/Running/)).toBeNull();

  // ...and the one about routines reads the newest page again, once, and the run is on screen.
  act(() =>
    socket.say({
      changed: ["routines", "activity"],
      organizationId: ORG,
      botId: "b1",
    }),
  );
  await waitFor(() => expect(view.getAllByText(/Running/).length).toBe(1));
  expect(runReads()).toEqual([
    `${BASE}/routines/r1/runs?limit=20`,
    `${BASE}/routines/r1/runs?limit=20`,
  ]);

  // Older runs on Show more, one page.
  act(() => view.getByRole("button", { name: "Show more" }).click());
  await waitFor(() => expect(view.getAllByRole("listitem").length).toBe(41));
  expect(runReads().at(-1)).toBe(`${BASE}/routines/r1/runs?limit=20&cursor=20`);
});

test("from a server that sends no hints, the history is polled only slowly", async () => {
  server.sends = [];
  await draw();
  const delays = [...intervals.values()].map(({ delay }) => delay);
  expect(delays.length).toBeGreaterThan(0);
  for (const delay of delays) expect(delay).toBeGreaterThanOrEqual(60_000);
  server.sends = [...HINT_KINDS];
});

test("forty approval cards drawn one after another read the queue once, and none of the settings", async () => {
  await draw();
  for (let count = 1; count <= 40; count++) {
    act(() => showCards(count));
    await act(settleReactWork);
  }
  const approvalReads = requests.filter((request) =>
    request.startsWith(`${BASE}/people/me/`),
  );
  expect(approvalReads.sort()).toEqual([
    `${BASE}/people/me/approvals?limit=100`,
    `${BASE}/people/me/questions?limit=100`,
  ]);
});

test("a hint names only what it is about", () => {
  expect(parseDataChanged('{"changed":["components","future"]}', ORG)).toEqual({
    changed: ["components"],
  });
  expect(parseDataChanged('{"changed":["future"]}', ORG)).toBeNull();
  // A conversation's activity is not a hint, nor is a resync.
  expect(
    parseDataChanged('{"channelId":"c1","changed":["bots"]}', ORG),
  ).toBeNull();
  expect(parseDataChanged('{"resync":true}', ORG)).toBeNull();
  // One Bot's components: that Bot's list, not another's.
  const [reads] = readsFor("components", "b1");
  expect(
    reads?.predicate?.({ queryKey: ["components", "for-agent", "b1"] }),
  ).toBe(true);
  expect(
    reads?.predicate?.({ queryKey: ["components", "for-agent", "b2"] }),
  ).toBe(false);
  expect(reads?.predicate?.({ queryKey: ["components", "list"] })).toBe(true);
});

test("a shared conversation's turn frame reads it again and reaches whoever shows it", async () => {
  const { socket, queryClient } = await draw();
  queryClient.setQueryData(groupKeys.detail("channel_s"), { lines: [] });
  queryClient.setQueryData(groupKeys.detail("channel_other"), { lines: [] });
  const heard: SharedLiveFrame[] = [];
  const stop = onSharedLive("channel_s", (frame) => heard.push(frame));
  act(() =>
    socket.say({
      conversationId: "channel_s",
      organizationId: ORG,
      turn: { messageId: "m1:b", botId: "b", status: "running", runId: "r1" },
    }),
  );
  act(() =>
    socket.say({
      conversationId: "channel_s",
      organizationId: ORG,
      typing: { personId: "u2", name: "Grace" },
    }),
  );
  stop();
  expect(heard.map((frame) => frame.kind)).toEqual(["turn", "typing"]);
  expect(
    queryClient.getQueryState(groupKeys.detail("channel_s"))?.isInvalidated,
  ).toBe(true);
  expect(
    queryClient.getQueryState(groupKeys.detail("channel_other"))?.isInvalidated,
  ).toBe(false);
});
