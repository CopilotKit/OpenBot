import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type InvalidateQueryFilters,
  QueryClient,
  QueryClientProvider,
  type QueryKey,
  useInfiniteQuery,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, within } from "@testing-library/react";
import {
  channelKeys,
  subthreadListInfiniteQueryOptions,
  waitingOnQueryOptions,
} from "@/lib/channels/queries";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { REQUESTS_AT_ONCE } from "@/lib/client";
import { missedHintKinds } from "@/lib/live/apply-hints";
import { keptBySocket, RESYNC_READ, RESYNC_SPREAD_MS } from "@/lib/live/resync";
import { taskKeys } from "@/lib/tasks/queries";
import { CONVERSATIONS_PATH, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * WHAT WAS SAID WHILE THE SOCKET WAS DOWN SHOWS ONCE IT IS BACK, IN EVERY TAB, READ ONCE.
 *
 * The server replays nothing a dropped socket missed (api/asyncapi.yaml). A take over and an archive
 * made while two tabs' sockets were down must still show in both: in the request dock's list of what
 * waits on the person, and in the list of subthreads. After each socket reopens, at a random moment,
 * what it keeps current on screen is read again once, in the background lane, within the page's cap
 * of requests at once; the first opening, which follows the page's own reads, reads nothing again.
 *
 * Driven through the real socket hook, the real list reads and their query caches, with only the
 * socket and the server stood in. The hook's waits (reconnecting, and the random moment before
 * reading again) are held by the test and run by hand, so nothing waits in real time.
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

/** Every read the server answered, requests in flight now and at most, and refusals for too many. */
let reads = 0;
/** What each read asked for. */
let asked: string[] = [];
/** The reads of the two lists, as opposed to what the socket's hook asks of the server for itself. */
const listReads = () =>
  asked.filter((path) => path.startsWith(`${CONVERSATIONS_PATH}?`)).length;
let inFlight = 0;
let mostInFlight = 0;
let tooMany = 0;

/** The hook's waits, held rather than run: a reconnect (`connect`) and the read after it (`readAgain`). */
type Held = { name: string; ms: number; run: () => void };
let held: Held[] = [];
let originalSetTimeout: typeof window.setTimeout;
let originalFetch: typeof fetch;
let originalWebSocket: typeof WebSocket;
type Globals = { WebSocket: typeof WebSocket };
const globals = globalThis as unknown as Globals;

function answer(url: URL): Response {
  if (url.pathname !== CONVERSATIONS_PATH) return problem(404, "Not here.");
  const all = [...server.values()];
  if (url.searchParams.get("needsInput") === "true")
    return NativeResponse.json({
      conversations: all.filter((one) => WAITING.includes(one.id)).map(row),
      nextCursor: null,
    });
  if (url.searchParams.get("subthreads") === "true")
    return NativeResponse.json({
      conversations: all.filter((one) => !one.archived).map(row),
      nextCursor: null,
    });
  return problem(404, "Not here.");
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = ServerSocket;
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      reads += 1;
      asked.push(`${url.pathname}?${url.searchParams}`);
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      // The page's cap of requests at once, as a server refusing more would.
      const refused = inFlight > REQUESTS_AT_ONCE;
      if (refused) tooMany += 1;
      // Answered on a later turn, so the requests asked together are in flight together.
      await new Promise((resolve) => originalSetTimeout(resolve, 0));
      inFlight -= 1;
      return refused ? problem(429, "Too many requests.") : answer(url);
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
});

afterAll(async () => {
  await settleReactWork();
  window.setTimeout = originalSetTimeout;
  globalThis.fetch = originalFetch;
  globals.WebSocket = originalWebSocket;
  await GlobalRegistrator.unregister();
});

/** A tab on a Bot's main chat: the dock's list of what waits on the person, and the subthreads. */
function Tab() {
  useChannelEvents();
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
          <li aria-label={one.id} key={one.id} />
        ))}
      </ul>
    </>
  );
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

type OpenTab = {
  view: ReturnType<typeof render>;
  client: QueryClient;
  /** Every read the resync asked for in this tab, with the lane it asked in. */
  resyncReads: unknown[];
};

function openTab(): OpenTab {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const resyncReads: unknown[] = [];
  client.getQueryCache().subscribe((event) => {
    if (event.type === "updated" && event.action.type === "fetch")
      resyncReads.push(event.action.meta);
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
  return { view, client, resyncReads };
}

const driverOf = (tab: OpenTab, id: string) =>
  within(
    within(tab.view.container).getByRole("list", { name: "Waiting on you" }),
  )
    .getByRole("listitem", { name: id })
    .getAttribute("data-driver");
const subthreadsOf = (tab: OpenTab) =>
  within(within(tab.view.container).getByRole("list", { name: "Subthreads" }))
    .queryAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));

function seed() {
  server = new Map(
    ["sa", "sb", "sc"].map((id) => [
      id,
      { id, driver: "bot", run: 3, archived: false },
    ]),
  );
  reads = 0;
  asked = [];
  inFlight = 0;
  mostInFlight = 0;
  tooMany = 0;
}

test("two tabs whose sockets dropped show a take over and an archive made meanwhile, reading no more than one load did", async () => {
  seed();
  const tabs = [openTab(), openTab()];
  await settle();
  const sockets = [...ServerSocket.opened];
  expect(sockets).toHaveLength(2);
  for (const socket of sockets) socket.open();
  await settle();
  // The first opening reads nothing again: one load of each tab's two lists.
  const load = reads;
  expect(listReads()).toBe(4);
  expect(held.filter((wait) => wait.name === "readAgain")).toEqual([]);
  for (const tab of tabs) {
    expect(driverOf(tab, "sa")).toBe("bot");
    expect(subthreadsOf(tab)).toEqual(["sa", "sb", "sc"]);
  }

  // Both sockets drop. Meanwhile the person takes sa over elsewhere and archives sc: no frame comes.
  for (const socket of sockets) socket.drop();
  server.set("sa", { id: "sa", driver: "person", run: 4, archived: false });
  server.set("sc", { id: "sc", driver: "bot", run: 3, archived: true });

  // Each tab reconnects. Nothing is read the moment it opens: after a random moment, within the spread.
  await runHeld("connect");
  const back = ServerSocket.opened.slice(2);
  expect(back).toHaveLength(2);
  for (const socket of back) socket.open();
  await settle();
  expect(reads).toBe(load);
  const waits = held.filter((wait) => wait.name === "readAgain");
  expect(waits).toHaveLength(2);
  for (const wait of waits) {
    expect(wait.ms).toBeGreaterThanOrEqual(RESYNC_SPREAD_MS / 2);
    expect(wait.ms).toBeLessThanOrEqual(RESYNC_SPREAD_MS);
  }
  for (const tab of tabs) tab.resyncReads.length = 0;

  await runHeld("readAgain");
  // Both tabs show what they missed, with nothing read by hand.
  for (const tab of tabs) {
    expect(driverOf(tab, "sa")).toBe("person");
    expect(subthreadsOf(tab)).toEqual(["sa", "sb"]);
    // One read of each list on screen, each in the background lane.
    expect(tab.resyncReads).toEqual([RESYNC_READ, RESYNC_READ]);
  }
  expect(reads - load).toBeLessThanOrEqual(load);
  expect(mostInFlight).toBeLessThanOrEqual(REQUESTS_AT_ONCE);
  expect(tooMany).toBe(0);
});

/*
 * WHAT THE RESYNC READS IS WHAT THE SOCKET WRITES. Every key the socket's handler patches or marks
 * stale, for every kind of frame it is sent, is one a resync reads again (`keptBySocket`), so a patch
 * added for a new kind of frame can't leave its reads stale after a reconnect unnoticed.
 */
test("every read a socket frame patches or marks stale is one a reconnect reads again", async () => {
  seed();
  const tab = openTab();
  await settle();
  (ServerSocket.opened[0] as ServerSocket).open();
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
  const roster = JSON.stringify(channelKeys.list());
  const unread = written.filter(
    (key) =>
      JSON.stringify(key) !== roster &&
      !keptBySocket({ queryKey: key, meta: undefined }),
  );
  expect(unread).toEqual([]);
});

test("a socket that drops and comes back twice before it reads again reads once", async () => {
  seed();
  const tab = openTab();
  await settle();
  const first = ServerSocket.opened[0] as ServerSocket;
  first.open();
  await settle();
  const load = reads;

  first.drop();
  await runHeld("connect");
  const second = ServerSocket.opened[1] as ServerSocket;
  second.open();
  second.drop();
  await runHeld("connect");
  const third = ServerSocket.opened[2] as ServerSocket;
  third.open();
  await settle();
  expect(held.filter((wait) => wait.name === "readAgain")).toHaveLength(1);

  server.set("sa", { id: "sa", driver: "person", run: 4, archived: false });
  tab.resyncReads.length = 0;
  await runHeld("readAgain");
  expect(driverOf(tab, "sa")).toBe("person");
  expect(reads - load).toBe(2);
  expect(tab.resyncReads).toEqual([RESYNC_READ, RESYNC_READ]);
});
