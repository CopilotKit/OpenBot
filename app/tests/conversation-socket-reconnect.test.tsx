import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { channelListQueryOptions } from "@/lib/channels/queries";
import {
  reconnectDelayMs,
  useChannelEvents,
} from "@/lib/channels/use-channel-events";
import { groupKeys } from "@/lib/groups";
import { type Hint, onHint } from "@/lib/live/hinted";
import { RESYNC_SPREAD_MS } from "@/lib/live/resync";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import {
  CONVERSATIONS_PATH,
  conversationPage,
  ORGANIZATION_PATH,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A DEPLOY CLOSES EVERYBODY'S CONVERSATION SOCKET AT ONCE. Each open tab reconnects and, on opening,
 * reads its conversations again. With a fixed wait every tab came back in the same moment and read
 * in the same moment: the server came back up to everybody at once. The wait is now drawn at random
 * (full jitter), and so is the moment a reconnected tab reads its lists again.
 *
 * Driven through the real hook and the real list query, many tabs at once, with the server speaking
 * on each tab's socket.
 */

/** How many open tabs one deploy drops. */
const TABS = 200;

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
}

const HERE = ORGANIZATION_PATH.split("/").at(-1) as string;
let listReads = 0;
const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;
let originalWebSocket: typeof WebSocket;
let originalOrganization: string | undefined;
let originalSetTimeout: typeof window.setTimeout;
type Globals = { WebSocket: typeof WebSocket };
const globals = globalThis as unknown as Globals;

/** What the hook asked to wait for: a reconnect (`connect`) or a read of the lists (`readAgain`). */
let waits: { name: string; ms: number }[] = [];

const serve = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), "http://127.0.0.1:3010");
  if (
    url.pathname === CONVERSATIONS_PATH &&
    (init?.method ?? "GET").toUpperCase() === "GET"
  ) {
    listReads++;
    return NativeResponse.json(conversationPage([]));
  }
  return NativeResponse.json({ error: "not served" }, { status: 404 });
}) as unknown as typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010" });
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = ServerSocket;
  globalThis.fetch = serve;
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(HERE);
  originalSetTimeout = window.setTimeout;
  window.setTimeout = ((
    handler: TimerHandler,
    ms?: number,
    ...rest: unknown[]
  ) => {
    if (typeof handler === "function")
      waits.push({ name: handler.name, ms: ms ?? 0 });
    return originalSetTimeout(handler, ms, ...rest);
  }) as typeof window.setTimeout;
});
afterEach(() => {
  cleanup();
  reading = true;
});
afterAll(async () => {
  await settleReactWork();
  window.setTimeout = originalSetTimeout;
  globalThis.fetch = originalFetch;
  globals.WebSocket = originalWebSocket;
  setCurrentOrganization(originalOrganization);
  GlobalRegistrator.unregister();
});

/**
 * Whether the tabs read their conversations yet. Held back until their sockets are live, the first
 * opening reads nothing again (`lib/live/resync.ts`), so what is measured is the reconnect alone.
 */
let reading = true;
const readingListeners = new Set<() => void>();
const onReading = (listener: () => void) => {
  readingListeners.add(listener);
  return () => {
    readingListeners.delete(listener);
  };
};
function startReading() {
  reading = true;
  act(() => {
    for (const listener of readingListeners) listener();
  });
}

function Tab() {
  useChannelEvents();
  const on = useSyncExternalStore(onReading, () => reading);
  useInfiniteQuery({ ...channelListQueryOptions(), enabled: on });
  return null;
}

/** The widest share of `values` that falls in any one `width`-wide slot. */
function busiestSlot(values: number[], width: number): number {
  const slots = new Map<number, number>();
  for (const value of values) {
    const slot = Math.floor(value / width);
    slots.set(slot, (slots.get(slot) ?? 0) + 1);
  }
  return Math.max(...slots.values()) / values.length;
}

test("after a deploy, the tabs it dropped reconnect and read their conversations spread over time, not all at once", async () => {
  ServerSocket.opened = [];
  listReads = 0;
  reading = false;
  const clients = Array.from(
    { length: TABS },
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Infinity } },
      }),
  );
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <>
          {clients.map((client, tab) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: one tab per slot, never reordered.
            <QueryClientProvider client={client} key={tab}>
              <Tab />
            </QueryClientProvider>
          ))}
        </>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  await waitFor(() => expect(ServerSocket.opened).toHaveLength(TABS));
  const first = [...ServerSocket.opened];
  act(() => {
    for (const socket of first) socket.onopen?.(new Event("open"));
  });
  // Each tab reads as it loads, once its socket is live, and not again for its first opening.
  startReading();
  await waitFor(() => expect(listReads).toBe(TABS));
  await act(settleReactWork);
  expect(listReads).toBe(TABS);
  expect(waits.filter((wait) => wait.name === "readAgain")).toEqual([]);

  // The deploy: every socket closes in the same moment.
  waits = [];
  act(() => {
    for (const socket of first)
      socket.onclose?.(new CloseEvent("close", { code: 1006 }));
  });
  const reconnects = waits
    .filter((wait) => wait.name === "connect")
    .map((wait) => wait.ms);
  expect(reconnects).toHaveLength(TABS);
  // Within the first try's half second, and spread across it: never every tab at one moment.
  expect(Math.max(...reconnects)).toBeLessThanOrEqual(500);
  expect(Math.max(...reconnects) - Math.min(...reconnects)).toBeGreaterThan(
    250,
  );
  expect(busiestSlot(reconnects, 50)).toBeLessThan(0.25);

  // Every tab comes back. None reads its conversations the moment it opens.
  await waitFor(() => expect(ServerSocket.opened).toHaveLength(TABS * 2), {
    timeout: 2_000,
  });
  const second = ServerSocket.opened.slice(TABS);
  const readsBefore = listReads;
  waits = [];
  act(() => {
    for (const socket of second) socket.onopen?.(new Event("open"));
  });
  await act(settleReactWork);
  expect(listReads).toBe(readsBefore);
  const reads = waits
    .filter((wait) => wait.name === "readAgain")
    .map((wait) => wait.ms);
  expect(reads).toHaveLength(TABS);
  expect(Math.max(...reads)).toBeLessThanOrEqual(RESYNC_SPREAD_MS);
  expect(busiestSlot(reads, 200)).toBeLessThan(0.25);

  // And each one does read again, within the spread: nothing missed while it was down stays missed.
  await waitFor(() => expect(listReads).toBe(readsBefore + TABS), {
    timeout: RESYNC_SPREAD_MS + 1_000,
  });
}, 10_000);

/**
 * The reads fed by the server's change hints (`lib/live/apply-hints.ts`) are read again after a
 * reconnect or a resync too, since a hint sent while the socket was down was never heard. They join
 * the spread-out read rather than going out the moment the socket opens, which every tab dropped by a
 * deploy would do together; the first opening, which follows the page's own reads, reads none.
 */
test("a reconnect or a resync reads every hint-fed list again but a Bot's grants, within the spread, never at the moment it opens", async () => {
  ServerSocket.opened = [];
  const heard: Hint[] = [];
  const stop = onHint((hint) => heard.push(hint));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  render(
    <RouterProvider
      router={createRouter({
        routeTree: createRootRoute({
          component: () => (
            <QueryClientProvider client={client}>
              <Tab />
            </QueryClientProvider>
          ),
        }),
        history: createMemoryHistory({ initialEntries: ["/"] }),
      })}
    />,
  );
  await waitFor(() => expect(ServerSocket.opened).toHaveLength(1));
  const first = ServerSocket.opened[0] as ServerSocket;
  act(() => first.onopen?.(new Event("open")));
  await act(settleReactWork);
  expect(heard).toHaveLength(0);

  const missed = (hint: Hint | undefined) => {
    expect(hint?.changed).toContain("memory");
    expect(hint?.changed).toContain("approvals");
    expect(hint?.changed).not.toContain("grants");
  };

  // The socket drops and comes back: nothing at the moment it opens, the hint-fed reads soon after.
  act(() => first.onclose?.(new CloseEvent("close", { code: 1006 })));
  await waitFor(() => expect(ServerSocket.opened).toHaveLength(2), {
    timeout: 2_000,
  });
  const second = ServerSocket.opened[1] as ServerSocket;
  act(() => second.onopen?.(new Event("open")));
  expect(heard).toHaveLength(0);
  await waitFor(() => expect(heard).toHaveLength(1), {
    timeout: RESYNC_SPREAD_MS + 1_000,
  });
  missed(heard[0]);

  // The server's resync: the same, within the spread.
  act(() =>
    second.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify({ resync: true }) }),
    ),
  );
  expect(heard).toHaveLength(1);
  await waitFor(() => expect(heard).toHaveLength(2), {
    timeout: RESYNC_SPREAD_MS + 1_000,
  });
  missed(heard[1]);
  stop();
}, 10_000);

/**
 * An open shared transcript is read again after a reconnect too: with "OpenBot picks", the picked
 * Bot's line is told to the others only by turn frames, and one sent while the socket was down was
 * never heard.
 */
test("a reconnect reads an open shared transcript again, within the spread", async () => {
  ServerSocket.opened = [];
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(groupKeys.detail("shared-1"), { messages: [] });
  render(
    <RouterProvider
      router={createRouter({
        routeTree: createRootRoute({
          component: () => (
            <QueryClientProvider client={client}>
              <Tab />
            </QueryClientProvider>
          ),
        }),
        history: createMemoryHistory({ initialEntries: ["/"] }),
      })}
    />,
  );
  await waitFor(() => expect(ServerSocket.opened).toHaveLength(1));
  const first = ServerSocket.opened[0] as ServerSocket;
  act(() => first.onopen?.(new Event("open")));
  await act(settleReactWork);
  const transcript = () =>
    client.getQueryState(groupKeys.detail("shared-1"))?.isInvalidated;
  expect(transcript()).toBe(false);

  act(() => first.onclose?.(new CloseEvent("close", { code: 1006 })));
  await waitFor(() => expect(ServerSocket.opened).toHaveLength(2), {
    timeout: 2_000,
  });
  act(() =>
    (ServerSocket.opened[1] as ServerSocket).onopen?.(new Event("open")),
  );
  await waitFor(() => expect(transcript()).toBe(true), {
    timeout: RESYNC_SPREAD_MS + 1_000,
  });
}, 10_000);

test("the wait before reconnecting grows with each try, up to thirty seconds, and is drawn anywhere below that", () => {
  const draws = Array.from({ length: 10_000 }, (_, client) => client / 10_000);
  for (const [attempt, ceiling] of [
    [0, 500],
    [1, 1_000],
    [3, 4_000],
    [6, 30_000],
    [20, 30_000],
  ] as const) {
    const delays = draws.map((draw) => reconnectDelayMs(attempt, draw));
    expect(Math.min(...delays)).toBe(0);
    expect(Math.max(...delays)).toBeLessThanOrEqual(ceiling);
    expect(Math.max(...delays)).toBeGreaterThan(ceiling * 0.99);
  }
});
