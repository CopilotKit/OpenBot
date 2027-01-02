import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  RESUME_CURSOR,
  RESUME_FROM_QUERY,
} from "@openbot/shared/client-capabilities";
import { QueryClientProvider, useInfiniteQuery } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, within } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import {
  subthreadListInfiniteQueryOptions,
  waitingOnQueryOptions,
} from "@/lib/channels/queries";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { OpenBotQueryClient } from "@/query-client";
import { CONVERSATIONS_PATH, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A SHORT DROP NO LONGER RELOADS EVERY LIST.
 *
 * The socket keeps the last cursor it was sent and names it when it opens again (`resumeFrom`). An
 * OpenBot that can say what it missed sends that again, in order, and answers `resumed: true`: what
 * was missed shows, each message once, and nothing on screen is read afresh. One that can't (the
 * cursor is too old, or something in what was missed is no longer the person's to see) answers
 * `resumed: false`, and one from before cursors says nothing at all: either way everything on screen
 * is read afresh, as it always was (reconnect-resync.test.tsx).
 *
 * As the leaders do it: Socket.IO's connection state recovery (`socket.recovered`, otherwise the app
 * syncs), Ably's resume (`resumed: false` and the app catches up), server-sent events' Last-Event-ID.
 *
 * Driven through the real socket hook, the real list reads and the page's real query client, with
 * only the socket and the server stood in. The hook's waits are held by the test and run by hand.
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
  /** The server sends this frame. */
  say(frame: unknown) {
    act(() =>
      this.onmessage?.(
        new MessageEvent("message", { data: JSON.stringify(frame) }),
      ),
    );
  }
  /** What the socket named in opening. */
  query(name: string) {
    return new URL(this.url, "http://localhost").searchParams.get(name);
  }
}

/** What the server holds: each subthread's driver. */
type Subthread = { id: string; driver: string; run: number };
let server = new Map<string, Subthread>();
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
  archivedAt: null,
});

/** The lists read, in order. */
let listReads: ("waiting" | "subthreads")[] = [];

const listOf = (url: URL) =>
  url.pathname !== CONVERSATIONS_PATH
    ? undefined
    : url.searchParams.get("needsInput") === "true"
      ? ("waiting" as const)
      : url.searchParams.get("subthreads") === "true"
        ? ("subthreads" as const)
        : undefined;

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
      conversations: all.map(row),
      nextCursor: null,
    });
  return problem(404, "Not here.");
}

/** The hook's waits, held rather than run: a reconnect (`connect`) and the read after it (`readAgain`). */
type Held = { name: string; run: () => void };
let held: Held[] = [];
let originalSetTimeout: typeof window.setTimeout;
let originalFetch: typeof fetch;
let originalWebSocket: typeof WebSocket;
type Globals = { WebSocket: typeof WebSocket };
const globals = globalThis as unknown as Globals;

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
      const list = listOf(url);
      if (list) listReads.push(list);
      const answered = answer(url);
      await new Promise((resolve) => originalSetTimeout(resolve, 0));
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
      held.push({ name: handler.name, run: handler as () => void });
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

let listsShown = false;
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
          <li
            aria-label={one.id}
            data-driver={one.driver}
            data-said={one.lastMessage ?? ""}
            key={one.id}
          />
        ))}
      </ul>
    </>
  );
}

function Tab() {
  useChannelEvents();
  const shown = useSyncExternalStore(onShown, () => listsShown);
  return shown ? <Lists /> : null;
}

async function settle() {
  for (let turn = 0; turn < 20; turn += 1)
    await act(() => new Promise((resolve) => originalSetTimeout(resolve, 0)));
  await act(settleReactWork);
}

async function runHeld(name: string) {
  const due = held.filter((wait) => wait.name === name);
  held = held.filter((wait) => wait.name !== name);
  for (const wait of due) act(() => wait.run());
  await settle();
}

function openTab() {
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
  return render(<RouterProvider router={router} />);
}

const item = (view: ReturnType<typeof render>, list: string, id: string) =>
  within(within(view.container).getByRole("list", { name: list })).getByRole(
    "listitem",
    { name: id },
  );

/** A Bot's line in subthread sa, as the socket sends it. */
const line = (text: string, second: number, cursor: string) => ({
  channelId: "sa",
  organizationId: "default",
  lastMessage: text,
  lastMessageAt: `2027-01-02T10:00:${String(second).padStart(2, "0")}.000Z`,
  lastMessageAgentId: LEDGER,
  cursor,
});

/**
 * A tab whose socket opened, read its lists once it was live, heard one line (cursor `c1`), and
 * dropped; then reconnected, the new socket opened. Returns the tab, the new socket and the reads
 * the load took.
 */
async function droppedAndBack() {
  server = new Map(
    ["sa", "sb", "sc"].map((id) => [id, { id, driver: "bot", run: 3 }]),
  );
  listReads = [];
  listsShown = false;
  const view = openTab();
  await settle();
  const first = ServerSocket.opened[0] as ServerSocket;
  // It says it keeps cursors, and has none to name yet.
  expect(first.query("capabilities")?.split(" ")).toContain(RESUME_CURSOR);
  expect(first.query(RESUME_FROM_QUERY)).toBeNull();
  first.open();
  first.say({ type: "conversationCursor", cursor: "c0", resumed: false });
  await settle();
  showLists();
  await settle();
  const load = listReads.length;
  expect(load).toBe(2);
  first.say(line("First", 1, "c1"));
  await settle();
  expect(item(view, "Subthreads", "sa").getAttribute("data-said")).toBe(
    "First",
  );

  first.drop();
  await runHeld("connect");
  const back = ServerSocket.opened[1] as ServerSocket;
  // It names where it left off.
  expect(back.query(RESUME_FROM_QUERY)).toBe("c1");
  back.open();
  await settle();
  return { view, back, load };
}

test("a short drop picks up where it left off: what was missed shows once each, and nothing is read afresh", async () => {
  const { view, back, load } = await droppedAndBack();

  // Sent again, then the answer, then live: the newer line, and the one sent again arriving live too.
  back.say(line("Second", 2, "c2"));
  back.say({ type: "conversationCursor", cursor: "c2", resumed: true });
  back.say(line("Third", 3, "c3"));
  back.say(line("Second", 2, "c2"));
  await settle();
  await runHeld("readAgain");

  // What was missed shows, and the line sent twice was laid once: the newest stays.
  expect(item(view, "Subthreads", "sa").getAttribute("data-said")).toBe(
    "Third",
  );
  // Nothing on screen was read afresh.
  expect(listReads.slice(load)).toEqual([]);
});

test("not resumed: everything on screen is read afresh, as before", async () => {
  const { view, back, load } = await droppedAndBack();
  // Taken over while the socket was down, and the cursor too old to say so.
  server.set("sa", { id: "sa", driver: "person", run: 4 });
  back.say({ type: "conversationCursor", cursor: "c9", resumed: false });
  await runHeld("readAgain");

  expect(item(view, "Waiting on you", "sa").getAttribute("data-driver")).toBe(
    "person",
  );
  expect(listReads.slice(load).sort()).toEqual(["subthreads", "waiting"]);
});

test("an OpenBot from before cursors says nothing on opening: everything on screen is read afresh, as before", async () => {
  const { view, back, load } = await droppedAndBack();
  server.set("sa", { id: "sa", driver: "person", run: 4 });
  // No answer comes, and nothing carries a cursor.
  back.say({ ...line("Live, no cursor", 4, ""), cursor: undefined });
  await runHeld("readAgain");

  expect(item(view, "Waiting on you", "sa").getAttribute("data-driver")).toBe(
    "person",
  );
  expect(listReads.slice(load).sort()).toEqual(["subthreads", "waiting"]);
});
