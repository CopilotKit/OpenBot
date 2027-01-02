import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type InvalidateQueryFilters,
  QueryClientProvider,
  type QueryKey,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, within } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import {
  channelKeys,
  subthreadListInfiniteQueryOptions,
  waitingOnQueryOptions,
} from "@/lib/channels/queries";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { REQUESTS_AT_ONCE } from "@/lib/client";
import { missedHintKinds } from "@/lib/live/apply-hints";
import { RESYNC_SPREAD_MS, resyncCovers } from "@/lib/live/resync";
import {
  delegatingConversationsQueryOptions,
  taskKeys,
  taskQueryOptions,
} from "@/lib/tasks/queries";
import { OpenBotQueryClient } from "@/query-client";
import { CONVERSATIONS_PATH, problem, TASKS_PATH } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * WHAT WAS SAID WHILE THE SOCKET WASN'T LIVE SHOWS ONCE IT IS, IN EVERY TAB, READ ONCE.
 *
 * A server that doesn't resume the socket sends again nothing it wasn't live for, and says nothing on
 * opening (api/asyncapi.yaml; resumed, see resume-cursor.test.tsx). A take over and an archive
 * made while two tabs' sockets were down must still show in both: in the request dock's list of what
 * waits on the person, and in the list of subthreads. After each socket reopens, at a random moment,
 * what it keeps current on screen is read again once, in the background lane, within the page's cap
 * of requests at once.
 *
 * The first opening is a window too: a list answered before the socket was live, or still being
 * answered as it opened, may hold what changed before it. The first opening reads again the
 * conversations and their lists among them, and nothing else the socket keeps current, as it always
 * has; a page whose reads start once the socket is live reads nothing again.
 *
 * Driven through the real socket hook, the real list reads, the page's real query client (its lanes)
 * and the page's real request limiter, with only the socket and the server stood in. The hook's waits
 * (reconnecting, and the random moment before reading again) are held by the test and run by hand, so
 * nothing waits in real time.
 */

const NativeResponse = globalThis.Response;
const LEDGER = "ledger";
const MAIN = "main-ledger";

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
  open() {
    act(() => this.onopen?.(new Event("open")));
  }
  drop() {
    act(() => this.onclose?.(new CloseEvent("close", { code: 1006 })));
  }
}

/** What the server holds: each subthread's driver, and whether it is archived. */
type Subthread = { id: string; driver: string; run: number; archived: boolean };
let server = new Map<string, Subthread>();
/** The subthreads something waits on the person in. */
const WAITING = ["sa", "sb"];

const row = (one: Subthread) => ({
  id: one.id,
  name: `Work ${one.id}`,
  botIds: [LEDGER],
  threadId: `thread-${one.id}`,
  active: true,
  lastMessageAt: null,
  createdAt: "2026-12-30T09:00:00.000Z",
  originConversationId: MAIN,
  driver: one.driver,
  tookOver: one.driver === "person",
  run: one.run,
  archivedAt: one.archived ? "2026-12-31T09:00:00.000Z" : null,
});

/** A task sa handed out, as the API answers it, still being worked on. */
const wireTask = () => ({
  id: "t1",
  botId: LEDGER,
  conversationId: "t1_thread",
  threadId: "t1_t",
  title: "Task t1",
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originConversationId: MAIN,
  status: "working",
  failure: null,
  failedAt: null,
  next: null,
  resolvedAt: null,
  lastActivityAt: "2027-01-01T09:00:00.000Z",
  createdAt: "2027-01-01T09:00:00.000Z",
  updatedAt: "2027-01-01T09:00:00.000Z",
});

/**
 * A read of one of the lists (the dock's, the subthreads, the task list) or of the task's card, and
 * whether it went to the browser in the background lane.
 */
type ListRead = {
  list: "waiting" | "subthreads" | "tasks" | "card";
  low: boolean;
};
let listReads: ListRead[] = [];
/** Requests in flight now and at most, and refusals for too many. */
let inFlight = 0;
let mostInFlight = 0;
let tooMany = 0;
/** While set, the list of subthreads is answered from the moment it was asked, once this settles. */
let holdSubthreads: Promise<void> | undefined;

/** The hook's waits, held rather than run: a reconnect (`connect`) and the read after it (`readAgain`). */
type Held = { name: string; ms: number; run: () => void };
let held: Held[] = [];
let originalSetTimeout: typeof window.setTimeout;
let originalFetch: typeof fetch;
let originalWebSocket: typeof WebSocket;
type Globals = { WebSocket: typeof WebSocket };
const globals = globalThis as unknown as Globals;

const listOf = (url: URL): ListRead["list"] | undefined =>
  url.pathname === TASKS_PATH
    ? "tasks"
    : url.pathname === `${TASKS_PATH}/t1`
      ? "card"
      : url.pathname !== CONVERSATIONS_PATH
        ? undefined
        : url.searchParams.get("needsInput") === "true"
          ? "waiting"
          : url.searchParams.get("subthreads") === "true"
            ? "subthreads"
            : undefined;

/** The server's answer, as it stands the moment it is asked. */
function answer(url: URL): Response {
  const all = [...server.values()];
  const list = listOf(url);
  if (list === "waiting")
    return NativeResponse.json({
      conversations: all.filter((one) => WAITING.includes(one.id)).map(row),
      nextCursor: null,
    });
  if (list === "subthreads")
    return NativeResponse.json({
      conversations: all.filter((one) => !one.archived).map(row),
      nextCursor: null,
    });
  if (list === "tasks")
    return NativeResponse.json({ tasks: [wireTask()], nextCursor: null });
  if (list === "card") return NativeResponse.json({ task: wireTask() });
  return problem(404, "Not here.");
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = ServerSocket;
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const list = listOf(url);
      if (list) listReads.push({ list, low: init?.priority === "low" });
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      // The page's cap of requests at once, as a server refusing more would.
      const refused = inFlight > REQUESTS_AT_ONCE;
      if (refused) tooMany += 1;
      const answered = refused
        ? problem(429, "Too many requests.")
        : answer(url);
      // Answered on a later turn, so the requests asked together are in flight together.
      await new Promise((resolve) => originalSetTimeout(resolve, 0));
      if (list === "subthreads" && holdSubthreads) await holdSubthreads;
      inFlight -= 1;
      return answered;
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
  originalSetTimeout = window.setTimeout;
  window.setTimeout = ((
    handler: TimerHandler,
    ms?: number,
    ...rest: unknown[]
  ) => {
    if (
      typeof handler === "function" &&
      (handler.name === "connect" || handler.name === "readAgain")
    ) {
      held.push({
        name: handler.name,
        ms: ms ?? 0,
        run: handler as () => void,
      });
      return 0;
    }
    return originalSetTimeout(handler, ms, ...rest);
  }) as typeof window.setTimeout;
});

afterEach(() => {
  cleanup();
  held = [];
  ServerSocket.opened = [];
  holdSubthreads = undefined;
});

afterAll(async () => {
  await settleReactWork();
  window.setTimeout = originalSetTimeout;
  globalThis.fetch = originalFetch;
  globals.WebSocket = originalWebSocket;
  await GlobalRegistrator.unregister();
});

/** Whether the tabs show their lists yet: held back, they are read only once asked to show. */
let listsShown = true;
const shownListeners = new Set<() => void>();
function showLists() {
  listsShown = true;
  act(() => {
    for (const listener of shownListeners) listener();
  });
}
const onShown = (listener: () => void) => {
  shownListeners.add(listener);
  return () => {
    shownListeners.delete(listener);
  };
};

/** Whether the chat also shows a task it handed out: its card, and the sidebar's read of the task list. */
let withTasks = false;

/** A task's card under the reply that handed it out, and the sidebar that reads the task list. */
function Tasks() {
  const card = useQuery(taskQueryOptions("t1")).data;
  useQuery(delegatingConversationsQueryOptions());
  return card ? (
    <article aria-label="Task t1" data-state={card.status} />
  ) : null;
}

/** A Bot's main chat: the dock's list of what waits on the person, and the subthreads. */
function Lists() {
  const waiting = useInfiniteQuery(waitingOnQueryOptions(LEDGER)).data;
  const subthreads = useInfiniteQuery(
    subthreadListInfiniteQueryOptions(LEDGER, undefined),
  ).data;
  return (
    <>
      <ul aria-label="Waiting on you">
        {waiting?.map((one) => (
          <li aria-label={one.id} data-driver={one.driver} key={one.id} />
        ))}
      </ul>
      <ul aria-label="Subthreads">
        {subthreads?.map((one) => (
          <li aria-label={one.id} data-driver={one.driver} key={one.id} />
        ))}
      </ul>
      {withTasks ? <Tasks /> : null}
    </>
  );
}

/** A tab: the app's one socket, and the chat's lists once they are shown. */
function Tab() {
  useChannelEvents();
  const shown = useSyncExternalStore(onShown, () => listsShown);
  return shown ? <Lists /> : null;
}

/** Let every read asked for answer, and what it draws be drawn. */
async function settle() {
  for (let turn = 0; turn < 20; turn += 1)
    await act(() => new Promise((resolve) => originalSetTimeout(resolve, 0)));
  await act(settleReactWork);
}

/** Run, and forget, the held waits of one kind. */
async function runHeld(name: string) {
  const due = held.filter((wait) => wait.name === name);
  held = held.filter((wait) => wait.name !== name);
  for (const wait of due) act(() => wait.run());
  await settle();
}

const readsAgainHeld = () => held.filter((wait) => wait.name === "readAgain");

type OpenTab = {
  view: ReturnType<typeof render>;
  client: OpenBotQueryClient;
};

function openTab(): OpenTab {
  const client = new OpenBotQueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <Tab />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(<RouterProvider router={router} />);
  return { view, client };
}

const driverOf = (tab: OpenTab, id: string, list = "Waiting on you") =>
  within(within(tab.view.container).getByRole("list", { name: list }))
    .getByRole("listitem", { name: id })
    .getAttribute("data-driver");
const cardStateOf = (tab: OpenTab) =>
  within(tab.view.container)
    .getByRole("article", { name: "Task t1" })
    .getAttribute("data-state");
const subthreadsOf = (tab: OpenTab) =>
  within(within(tab.view.container).getByRole("list", { name: "Subthreads" }))
    .queryAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));

/**
 * A fresh server, and the tabs' lists shown at once (`shown`) or only once asked to, with a task's
 * card and the task list or without (`tasks`).
 */
function seed({ shown, tasks = false }: { shown: boolean; tasks?: boolean }) {
  withTasks = tasks;
  server = new Map(
    ["sa", "sb", "sc"].map((id) => [
      id,
      { id, driver: "bot", run: 3, archived: false },
    ]),
  );
  listReads = [];
  inFlight = 0;
  mostInFlight = 0;
  tooMany = 0;
  listsShown = shown;
}

const takeOver = (id: string) =>
  server.set(id, { id, driver: "person", run: 4, archived: false });
const archive = (id: string) =>
  server.set(id, { id, driver: "bot", run: 3, archived: true });

test("two tabs whose sockets dropped show a take over and an archive made meanwhile, reading no more than one load did", async () => {
  // A load whose reads start once the socket is live: the first opening reads nothing again.
  seed({ shown: false });
  const tabs = [openTab(), openTab()];
  await settle();
  const sockets = [...ServerSocket.opened];
  expect(sockets).toHaveLength(2);
  for (const socket of sockets) socket.open();
  await settle();
  showLists();
  await settle();
  const load = listReads.length;
  expect(load).toBe(4);
  expect(readsAgainHeld()).toEqual([]);
  for (const tab of tabs) {
    expect(driverOf(tab, "sa")).toBe("bot");
    expect(subthreadsOf(tab)).toEqual(["sa", "sb", "sc"]);
  }

  // Both sockets drop. Meanwhile the person takes sa over elsewhere and archives sc: no frame comes.
  for (const socket of sockets) socket.drop();
  takeOver("sa");
  archive("sc");

  // Each tab reconnects. Nothing is read the moment it opens: after a random moment, within the spread.
  await runHeld("connect");
  const back = ServerSocket.opened.slice(2);
  expect(back).toHaveLength(2);
  for (const socket of back) socket.open();
  await settle();
  expect(listReads).toHaveLength(load);
  const waits = readsAgainHeld();
  expect(waits).toHaveLength(2);
  for (const wait of waits) {
    expect(wait.ms).toBeGreaterThanOrEqual(RESYNC_SPREAD_MS / 2);
    expect(wait.ms).toBeLessThanOrEqual(RESYNC_SPREAD_MS);
  }

  await runHeld("readAgain");
  // Both tabs show what they missed, with nothing read by hand.
  for (const tab of tabs) {
    expect(driverOf(tab, "sa")).toBe("person");
    expect(subthreadsOf(tab)).toEqual(["sa", "sb"]);
  }
  // One read of each list on screen in each tab, each sent to the browser in the background lane.
  const again = listReads.slice(load);
  expect(again).toHaveLength(4);
  expect(again.filter((read) => read.list === "subthreads")).toHaveLength(2);
  expect(again.every((read) => read.low)).toBe(true);
  expect(again.length).toBeLessThanOrEqual(load);
  expect(mostInFlight).toBeLessThanOrEqual(REQUESTS_AT_ONCE);
  expect(tooMany).toBe(0);
});

test("a take over made after the chat was read but before the socket first opened shows once it has, the conversation lists alone read again", async () => {
  // The page's lists and the task's card are read as it loads, before its socket is live.
  seed({ shown: true, tasks: true });
  const tab = openTab();
  await settle();
  expect(driverOf(tab, "sa", "Subthreads")).toBe("bot");
  expect(cardStateOf(tab)).toBe("working");
  const load = listReads.length;
  expect(listReads.map((read) => read.list).sort()).toEqual([
    "card",
    "subthreads",
    "tasks",
    "waiting",
  ]);

  // Between those answers and the socket opening, sa is taken over: the socket never tells it.
  takeOver("sa");
  (ServerSocket.opened[0] as ServerSocket).open();
  await settle();
  expect(listReads).toHaveLength(load);
  const waits = readsAgainHeld();
  expect(waits).toHaveLength(1);
  expect(waits[0]?.ms).toBeGreaterThanOrEqual(RESYNC_SPREAD_MS / 2);
  expect(waits[0]?.ms).toBeLessThanOrEqual(RESYNC_SPREAD_MS);

  await runHeld("readAgain");
  expect(driverOf(tab, "sa", "Subthreads")).toBe("person");
  // The list of subthreads alone, once, in the background lane: the first opening reads again the
  // conversations and their lists, never the dock's list, the task list or a card.
  const again = listReads.slice(load);
  expect(again.map((read) => read.list)).toEqual(["subthreads"]);
  expect(again.every((read) => read.low)).toBe(true);
});

test("a list still being answered as the socket first opens is read again once it is answered", async () => {
  seed({ shown: true });
  let release = () => {};
  holdSubthreads = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tab = openTab();
  await settle();
  // The list of subthreads was asked, and its answer taken, before the socket was live.
  expect(listReads.map((read) => read.list).sort()).toEqual([
    "subthreads",
    "waiting",
  ]);
  (ServerSocket.opened[0] as ServerSocket).open();
  archive("sc");
  await settle();
  // The random moment passes while the answer is still on its way.
  await runHeld("readAgain");

  release();
  await settle();
  // The answer as it was asked, then the list read again once it came: sc is gone.
  expect(subthreadsOf(tab)).toEqual(["sa", "sb"]);
  const subthreadReads = listReads.filter((read) => read.list === "subthreads");
  expect(subthreadReads).toHaveLength(2);
  expect(subthreadReads[1]?.low).toBe(true);
});

/*
 * WHAT THE RESYNC READS IS WHAT THE SOCKET WRITES. Every key the socket's handler patches or marks
 * stale, for every kind of frame it is sent, is one a resync brings up to date (`resyncCovers`): read
 * again itself, or, for a task's card with the task list on screen, laid from the list read again. So
 * a patch added for a new kind of frame can't leave its reads stale after a reconnect unnoticed.
 */
test("every read a socket frame patches or marks stale is one a reconnect brings up to date", async () => {
  seed({ shown: false, tasks: true });
  const tab = openTab();
  await settle();
  (ServerSocket.opened[0] as ServerSocket).open();
  showLists();
  await settle();
  const written: QueryKey[] = [];
  const client = tab.client;
  const setQueryData = client.setQueryData.bind(client);
  const invalidateQueries = client.invalidateQueries.bind(client);
  client.setQueryData = ((key: QueryKey, updater: never, options: never) => {
    written.push(key);
    return setQueryData(key, updater, options);
  }) as typeof client.setQueryData;
  client.invalidateQueries = ((
    filters?: InvalidateQueryFilters,
    ...rest: never[]
  ) => {
    for (const query of client.getQueryCache().findAll(filters))
      written.push(query.queryKey);
    if (filters?.queryKey && !filters.predicate) written.push(filters.queryKey);
    return invalidateQueries(filters, ...rest);
  }) as typeof client.invalidateQueries;
  // A card of a task run in sa, and sa read by its id, as a conversation's screen holds them.
  client.setQueryData(taskKeys.one("t1"), {
    id: "t1",
    channelId: "sa",
    originChannelId: MAIN,
    status: "working",
  });
  client.setQueryData(channelKeys.detail("sa"), row(server.get("sa") as never));
  written.length = 0;

  const socket = ServerSocket.opened[0] as ServerSocket;
  const say = (frame: unknown) =>
    act(() =>
      socket.onmessage?.(
        new MessageEvent("message", { data: JSON.stringify(frame) }),
      ),
    );
  const quiet = {
    lastMessage: null,
    lastMessageAt: null,
    lastMessageAgentId: null,
  };
  say({
    channelId: "sa",
    lastMessage: "Done",
    lastMessageAt: "2027-01-01T10:00:00.000Z",
    lastMessageAgentId: LEDGER,
  });
  say({
    channelId: "sa",
    ...quiet,
    busy: true,
    work: [],
    workAt: "2027-01-01T10:00:01.000000Z",
  });
  say({
    channelId: "sa",
    ...quiet,
    work: [],
    workAt: "2027-01-01T10:00:02.000000Z",
  });
  say({ channelId: "sa", ...quiet, busy: false });
  say({ channelId: "sa", ...quiet, driver: "person", run: 9 });
  say({ channelId: "sa", ...quiet, summary: "Renamed" });
  say({ channelId: "sb", ...quiet, deleted: true });
  say({ changed: missedHintKinds(), organizationId: "default" });
  await settle();

  // The frames reached the lists on screen, a task's card and a conversation's own read.
  const keys = written.map((key) => JSON.stringify(key));
  for (const key of [
    channelKeys.waitingOn(LEDGER),
    channelKeys.subthreadList(LEDGER, null),
    channelKeys.detail("sa"),
    taskKeys.one("t1"),
  ])
    expect(keys).toContain(JSON.stringify(key));
  const unread = written.filter(
    (key) => !resyncCovers(client, { queryKey: key, meta: undefined }),
  );
  expect(unread).toEqual([]);
});

test("a socket that drops and comes back twice before its first opening's read reads once", async () => {
  // Lists read before the socket was live: its first opening will read them again.
  seed({ shown: true });
  const tab = openTab();
  await settle();
  const first = ServerSocket.opened[0] as ServerSocket;
  first.open();
  await settle();
  const load = listReads.length;
  expect(readsAgainHeld()).toHaveLength(1);

  first.drop();
  await runHeld("connect");
  const second = ServerSocket.opened[1] as ServerSocket;
  second.open();
  second.drop();
  await runHeld("connect");
  const third = ServerSocket.opened[2] as ServerSocket;
  third.open();
  await settle();
  expect(readsAgainHeld()).toHaveLength(1);

  takeOver("sa");
  await runHeld("readAgain");
  expect(driverOf(tab, "sa")).toBe("person");
  expect(listReads.length - load).toBe(2);
  expect(listReads.slice(load).every((read) => read.low)).toBe(true);
});
