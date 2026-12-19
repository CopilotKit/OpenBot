import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type InfiniteData,
  QueryClient,
  QueryClientProvider,
  type UseInfiniteQueryResult,
  useInfiniteQuery,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  type ChannelPage,
  type ChannelSummary,
  CONVERSATION_MAX_PAGES,
  channelKeys,
  channelListQueryOptions,
  newestRosterRows,
  rosterOffsetOf,
} from "@/lib/channels/queries";
import {
  RECOVERY_READ_SPREAD_MS,
  useChannelEvents,
} from "@/lib/channels/use-channel-events";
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
 * THE ROSTER IS READ AGAIN FROM ITS FIRST PAGE, NOT FROM EVERY PAGE IT HOLDS.
 *
 * A reconnect, and a Bot's line in a conversation no loaded page holds, used to mark the whole
 * roster stale, and an infinite query is read again page by page, in a row: somebody who had
 * scrolled through a few hundred conversations waited on every one of those pages, one after
 * another, every time the socket came back. Now the first page is read on its own and laid over
 * the pages held (lib/channels/roster-head.ts).
 *
 * And the sidebar holds a bounded number of pages (`CONVERSATION_MAX_PAGES`): scrolled further,
 * the first pages are let go of, and read again, from where they were, when scrolled back to.
 *
 * Driven through the real hook and the real list query, against a stand-in server that pages the
 * way OpenBot's does: newest first, a keyset cursor, fifty to a page.
 */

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

const PAGE = 50;
const HERE = ORGANIZATION_PATH.split("/").at(-1) as string;
const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;
let originalWebSocket: typeof WebSocket;
let originalOrganization: string | undefined;
type Globals = { WebSocket: typeof WebSocket };
const globals = globalThis as unknown as Globals;

/** Every read of the roster, by its cursor ("" for the first page). */
let reads: string[] = [];

/** A conversation as the server lists it, the `n`th newest at the start. */
function conversation(n: number, at: string): ChannelSummary {
  return {
    id: `c${n}`,
    name: "Research Bot",
    agentIds: ["research"],
    threadId: `t${n}`,
    active: true,
    lastMessageAt: at,
    summary: `Conversation ${n}`,
    lastMessage: `line ${n}`,
    lastMessageAgentId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    pinned: false,
    lastReadAt: at,
  };
}

/** The server's roster, newest first. */
let server: ChannelSummary[] = [];

function seed(count: number) {
  const start = Date.parse("2026-12-01T00:00:00.000Z");
  server = Array.from({ length: count }, (_, n) =>
    conversation(n, new Date(start - n * 60_000).toISOString()),
  );
}

/** Somebody speaks in a conversation: it moves to the top, as the server orders it. */
function speakIn(id: string, at: string, line: string) {
  const row = server.find((one) => one.id === id);
  if (!row) throw new Error(`no ${id}`);
  server = [
    { ...row, lastMessage: line, lastMessageAt: at, lastReadAt: at },
    ...server.filter((one) => one.id !== id),
  ];
}

/*
 * A keyset cursor, as the server's is: it names the last row of the page, so the next page is the
 * rows after that one, wherever it is now.
 */
const serve = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), "http://127.0.0.1:3010");
  if (
    url.pathname === CONVERSATIONS_PATH &&
    (init?.method ?? "GET").toUpperCase() === "GET"
  ) {
    const cursor = url.searchParams.get("cursor") ?? "";
    reads.push(cursor);
    let start = 0;
    if (cursor) {
      const [at, id] = JSON.parse(atob(cursor)) as [string, string];
      start = server.findIndex(
        (one) =>
          (one.lastMessageAt as string) < at ||
          (one.lastMessageAt === at && one.id < id),
      );
      if (start < 0) start = server.length;
    }
    const page = server.slice(start, start + PAGE);
    const last = page.at(-1);
    const more = start + PAGE < server.length && last;
    return NativeResponse.json(
      conversationPage(
        page,
        more ? btoa(JSON.stringify([last.lastMessageAt, last.id])) : null,
      ),
    );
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
});
beforeEach(() => {
  ServerSocket.opened = [];
  reads = [];
});
afterEach(() => {
  cleanup();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  globals.WebSocket = originalWebSocket;
  setCurrentOrganization(originalOrganization);
  GlobalRegistrator.unregister();
});

type Roster = UseInfiniteQueryResult<ChannelSummary[]>;

/** The sidebar's roster as it reads the list: the live hook, and `maxPages`, as conversations-panel.tsx. */
function open() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const held: { roster?: Roster } = {};
  function Tab() {
    useChannelEvents();
    held.roster = useInfiniteQuery({
      ...channelListQueryOptions(),
      maxPages: CONVERSATION_MAX_PAGES,
      // Drawn again on every change, as the sidebar is: the test reads the result after the render.
      notifyOnChangeProps: "all",
    });
    return null;
  }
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
  const roster = () => {
    if (!held.roster) throw new Error("not drawn");
    return held.roster;
  };
  const cache = () =>
    client.getQueryData<InfiniteData<ChannelPage, unknown>>(
      channelKeys.list(),
    ) as InfiniteData<ChannelPage, unknown>;
  return { client, roster, cache };
}

/** Scroll down until `pages` pages have been read. */
async function scrollTo(
  roster: () => Roster,
  cache: () => InfiniteData<ChannelPage, unknown>,
  pages: number,
) {
  await waitFor(() => expect(roster().isSuccess).toBe(true));
  while (reads.filter((cursor) => cursor !== "").length < pages - 1) {
    await act(async () => {
      await roster().fetchNextPage();
    });
  }
  expect(cache().pages.length).toBe(Math.min(pages, CONVERSATION_MAX_PAGES));
  // Drawn: what the roster holds is what it shows.
  await waitFor(() =>
    expect(roster().data).toHaveLength(
      cache().pages.reduce((rows, page) => rows + page.channels.length, 0),
    ),
  );
}

/** The socket opens, as it does once the page has drawn: it reads the roster's first page. */
async function connect(roster: () => Roster) {
  await waitFor(() => expect(ServerSocket.opened.length).toBeGreaterThan(0));
  const socket = ServerSocket.opened.at(-1) as ServerSocket;
  act(() => socket.onopen?.(new Event("open")));
  // The page's own read, then the one the opening asks for, both landed.
  await waitFor(() =>
    expect(reads.filter((cursor) => cursor === "")).toHaveLength(2),
  );
  await act(settleReactWork);
  await waitFor(() => expect(roster().isFetching).toBe(false));
  return socket;
}

test("after a reconnect the roster reads its first page once, however many pages it holds, and a conversation spoken in further down moves to the top", async () => {
  seed(400);
  const { roster, cache } = open();
  const first = await connect(roster);
  await scrollTo(roster, cache, 5);
  expect(roster().data).toHaveLength(250);

  // While the socket is down, somebody speaks in a conversation on the fourth page.
  act(() => first.onclose?.(new CloseEvent("close", { code: 1006 })));
  speakIn("c180", "2026-12-02T00:00:00.000Z", "back again");
  await waitFor(() => expect(ServerSocket.opened).toHaveLength(2), {
    timeout: 2_000,
  });
  reads = [];
  const second = ServerSocket.opened[1] as ServerSocket;
  act(() => second.onopen?.(new Event("open")));
  await waitFor(() => expect(reads).toHaveLength(1), {
    timeout: RECOVERY_READ_SPREAD_MS + 1_000,
  });
  // A moment more: nothing else is read after it.
  await new Promise((resolve) => setTimeout(resolve, 200));
  await act(settleReactWork);
  expect(reads).toEqual([""]);

  // The roster reads as the server orders it: the conversation spoken in at the top, once, and
  // every other conversation held where it was.
  const rows = roster().data ?? [];
  expect(rows[0]?.id).toBe("c180");
  expect(rows[0]?.lastMessage).toBe("back again");
  expect(rows.filter((row) => row.id === "c180")).toHaveLength(1);
  expect(rows.map((row) => row.id)).toEqual(
    server.slice(0, rows.length).map((row) => row.id),
  );
}, 15_000);

test("a Bot's line in a conversation no loaded page holds reads the roster's first page once, not every page held", async () => {
  seed(400);
  const { roster, cache } = open();
  const socket = await connect(roster);
  await scrollTo(roster, cache, 5);
  reads = [];

  // A routine fires into a conversation from long ago: on the server's eighth page, not loaded.
  speakIn("c360", "2026-12-02T00:00:00.000Z", "Here is this week's summary.");
  act(() =>
    socket.onmessage?.(
      new MessageEvent("message", {
        data: JSON.stringify({
          channelId: "c360",
          lastMessage: "Here is this week's summary.",
          lastMessageAt: "2026-12-02T00:00:00.000Z",
          lastMessageAgentId: "research",
        }),
      }),
    ),
  );
  await waitFor(() => expect(roster().data?.[0]?.id).toBe("c360"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  await act(settleReactWork);
  expect(reads).toEqual([""]);
  expect(roster().data).toHaveLength(251);
}, 15_000);

test("a message in a conversation further down the roster moves its row to the top at once, with no read", async () => {
  seed(400);
  const { roster, cache } = open();
  const socket = await connect(roster);
  await scrollTo(roster, cache, 4);
  reads = [];

  act(() =>
    socket.onmessage?.(
      new MessageEvent("message", {
        data: JSON.stringify({
          channelId: "c170",
          lastMessage: "Done.",
          lastMessageAt: "2026-12-02T00:00:00.000Z",
          lastMessageAgentId: "research",
        }),
      }),
    ),
  );
  await waitFor(() => expect(roster().data?.[0]?.id).toBe("c170"));
  await act(settleReactWork);
  expect(reads).toEqual([]);
  expect(roster().data?.filter((row) => row.id === "c170")).toHaveLength(1);
  expect(roster().data).toHaveLength(200);
}, 15_000);

test("the sidebar holds at most its bound of pages, and reads a page it let go of again, from where it was, when scrolled back to", async () => {
  const pages = CONVERSATION_MAX_PAGES + 4;
  seed(PAGE * (pages + 2));
  const { roster, cache } = open();
  await connect(roster);
  await scrollTo(roster, cache, pages);

  // The first four pages were let go of: their places are counted, their rows are not held.
  expect(cache().pages).toHaveLength(CONVERSATION_MAX_PAGES);
  expect(rosterOffsetOf(cache().pageParams[0])).toBe(4 * PAGE);
  expect(roster().data?.[0]?.id).toBe(`c${4 * PAGE}`);
  expect(roster().hasPreviousPage).toBe(true);
  // Nothing offers these as the most recent (the command menu's Recent).
  expect(newestRosterRows(cache())).toEqual([]);

  // Scrolled back up: the page before the first held, read from the cursor that led to it.
  reads = [];
  await act(async () => {
    await roster().fetchPreviousPage();
  });
  expect(reads).toHaveLength(1);
  expect(reads[0]).not.toBe("");
  await waitFor(() => expect(roster().data?.[0]?.id).toBe(`c${3 * PAGE}`));
  expect(rosterOffsetOf(cache().pageParams[0])).toBe(3 * PAGE);
  // Still the bound: the page furthest down was let go of instead.
  expect(cache().pages).toHaveLength(CONVERSATION_MAX_PAGES);

  // All the way back to the top.
  for (let page = 0; page < 3; page++) {
    await act(async () => {
      await roster().fetchPreviousPage();
    });
    await waitFor(() => expect(roster().isFetching).toBe(false));
  }
  expect(reads.at(-1)).toBe("");
  await waitFor(() => expect(roster().data?.[0]?.id).toBe("c0"));
  expect(roster().hasPreviousPage).toBe(false);
  expect(newestRosterRows(cache())[0]?.id).toBe("c0");
  expect(rosterOffsetOf(cache().pageParams[0])).toBe(0);
}, 30_000);
