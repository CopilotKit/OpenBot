import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { useDockTakeOver } from "@/components/main-chat/use-dock-take-over";
import type { AgentChannel } from "@/lib/channels/queries";
import {
  type ChannelActivityEvent,
  useChannelEvents,
} from "@/lib/channels/use-channel-events";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import {
  CONVERSATIONS_PATH,
  ORGANIZATION_PATH,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A BOT'S MAIN CHAT KNOWS WHO DRIVES THE WORK ITS REQUESTS CAME FROM IN ONE READ.
 *
 * The main chat's dock leads with work its Bot drives, where Take over is, so it needs who drives each
 * conversation a request was raised in. FOUND ON STAGING (build 345, 1 Jan 2027): a main chat opened
 * cold with requests from eight older subthreads read each of them by its id, eight reads on top of
 * the screen's own. Where the server narrows lists (`listFilters`), the conversations something waits
 * in are one list read, whose rows the socket keeps live.
 *
 * Everything below `fetch` and the socket is real: the dock, its hooks, the socket's handler, the
 * generated client, the query cache.
 */
const NativeResponse = globalThis.Response;
const MAIN = "main-ledger";
const LEDGER = "ledger";
const REQUESTS = `${ORGANIZATION_PATH}/people/me/requests`;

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

/** Who drives each subthread, and its run, as the server has them now. */
let drivers = new Map<string, { driver: string; run: number }>();

const subthread = (id: string) => {
  const { driver, run } = drivers.get(id) ?? { driver: "bot", run: 1 };
  return {
    id,
    name: `Work ${id}`,
    botIds: [LEDGER],
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt: null,
    createdAt: "2026-12-30T09:00:00.000Z",
    originConversationId: MAIN,
    driver,
    tookOver: driver === "person",
    run,
  };
};

const request = (id: string, conversationId: string, minute: number) => {
  const at = new Date(Date.UTC(2026, 11, 31, 10, minute)).toISOString();
  return {
    id,
    version: 1,
    kind: "question",
    state: "open",
    botId: LEDGER,
    askingBotId: LEDGER,
    conversationId,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    subject: `Question ${id}`,
    message: null,
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: "question", id },
    job: {
      taskId: null,
      runId: null,
      title: `Question ${id}`,
      state: "running",
      canStop: false,
    },
    later: null,
    receipt: null,
  };
};

/** What the server lists as waiting on the person. */
let waiting: ReturnType<typeof request>[] = [];
/** Every conversation read by its id, and every read of the list of those something waits in. */
let readById: string[] = [];
let waitingListReads: URLSearchParams[] = [];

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
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (url.pathname === REQUESTS)
        return NativeResponse.json({
          requests: waiting,
          counts: { open: waiting.length, later: 0 },
          nextCursor: null,
        });
      if (
        url.pathname === CONVERSATIONS_PATH &&
        url.searchParams.get("needsInput") === "true"
      ) {
        waitingListReads.push(url.searchParams);
        const ids = [
          ...new Set(waiting.map((one) => one.conversationId)),
        ].filter((id) => id !== MAIN);
        return NativeResponse.json({
          conversations: ids.map(subthread),
          nextCursor: null,
        });
      }
      const one = url.pathname.match(
        new RegExp(`^${CONVERSATIONS_PATH}/([^/]+)$`),
      );
      if (one?.[1] && method === "GET") {
        readById.push(one[1]);
        if (one[1] === MAIN)
          return NativeResponse.json({
            conversation: {
              ...subthread(MAIN),
              main: true,
              originConversationId: null,
            },
          });
        return NativeResponse.json({ conversation: subthread(one[1]) });
      }
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  drivers = new Map();
  waiting = [];
  readById = [];
  waitingListReads = [];
  ServerSocket.opened = [];
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  globals.WebSocket = originalWebSocket;
  await GlobalRegistrator.unregister();
});

const MAIN_CHAT = {
  id: MAIN,
  name: "Ledger",
  agentIds: [LEDGER],
  threadId: "thread-main",
  active: true,
  lastMessageAt: null,
  main: true,
} as AgentChannel;

/** The main chat's dock, as the conversation screen draws it, with the app's socket. */
function MainChat() {
  useChannelEvents();
  const takeOver = useDockTakeOver(MAIN_CHAT);
  const dock = useRequestDock({
    ...takeOver,
    conversationId: MAIN,
    botId: LEDGER,
    botName: "Ledger",
    savedFinishOf: () => null,
    active: true,
    onReplyMessage: async () => undefined,
  });
  return <div>{dock.dock}</div>;
}

async function draw() {
  const organization = currentOrganizationId();
  queryClient.setQueryData(deploymentKeys.redesign(organization), true);
  queryClient.setQueryData(requestKeys.served(organization), true);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    mainConversations: true,
    listFilters: true,
  } satisfies DeploymentCapabilities);
  const router = createRouter({
    routeTree: createRootRoute({ component: MainChat }),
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
  return { view, socket };
}

const SUBTHREADS = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"];

test("a Bot's main chat opened cold with requests from eight older subthreads reads who drives them in one list, none by its id", async () => {
  // Every other one the Bot drives; the person took the rest over.
  for (const [at, id] of SUBTHREADS.entries())
    drivers.set(id, { driver: at % 2 === 0 ? "bot" : "person", run: 3 });
  waiting = SUBTHREADS.map((id, at) => request(`q-${id}`, id, at));
  const { view } = await draw();

  // The newest of the Bot's work leads, with Take over.
  await view.findByRole("heading", { name: "Question q-s7" });
  await view.findByRole("button", { name: "Take over" });
  await act(settleReactWork);

  expect(readById.filter((id) => SUBTHREADS.includes(id))).toEqual([]);
  expect(waitingListReads).toHaveLength(1);
  const asked = waitingListReads[0];
  expect(asked?.get("subthreads")).toBe("true");
  expect(asked?.get("botId")).toBe(LEDGER);
});

test("a take over in another tab moves the order here: work it took leaves the Bot's, with no Take over", async () => {
  drivers.set("sa", { driver: "bot", run: 3 });
  drivers.set("sb", { driver: "bot", run: 6 });
  drivers.set("sc", { driver: "bot", run: 2 });
  waiting = [request("q-a", "sa", 1), request("q-b", "sb", 2)];
  const { view, socket } = await draw();
  const user = userEvent.setup({ document });
  await view.findByRole("heading", { name: "Question q-b" });
  await view.findByRole("button", { name: "Take over" });

  // The person takes sb over in their other tab: the server tells this one who drives it now.
  drivers.set("sb", { driver: "person", run: 7 });
  const tookOver: ChannelActivityEvent = {
    channelId: "sb",
    lastMessage: null,
    lastMessageAt: null,
    lastMessageAgentId: null,
    driver: "person",
    run: 7,
  };
  act(() => socket.say(tookOver));
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Take over" })).toBeNull(),
  );

  // Two more arrive together: a newer one in sb, the person's now, and one in sc, the Bot's.
  waiting = [request("q-c", "sb", 4), request("q-d", "sc", 3), ...waiting];
  await act(() => queryClient.invalidateQueries({ queryKey: requestKeys.all }));
  // sc's is in no list this tab holds: read by its id, once, before the dock orders what arrived.
  await waitFor(() => expect(readById).toContain("sc"));
  await act(settleReactWork);
  expect(readById.filter((id) => id !== MAIN)).toEqual(["sc"]);
  const order: string[] = [];
  for (let step = 0; step < 4; step += 1) {
    const heading = await view.findByRole("heading", { name: /^Question / });
    order.push(heading.textContent ?? "");
    if (step < 3)
      await user.click(view.getByRole("button", { name: "Next request" }));
  }
  // The Bot's work before the person's: sc's request before sb's, though sb's is newer.
  expect(order).toEqual([
    "Question q-b",
    "Question q-a",
    "Question q-d",
    "Question q-c",
  ]);
});
