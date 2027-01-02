import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  environmentManager,
  focusManager,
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
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import {
  type HostAccessPendingOperation,
  hostAccessQueryOptions,
} from "@/lib/computers/host-access";
import { noteKindsSent } from "@/lib/live/hinted";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { settleReactWork } from "./settle-react-work";

/**
 * A BOT'S NEW ASK FOR A FOLDER SHOWS AT ONCE, ON THE SERVER'S WORD, NOT ON A POLL.
 *
 * FOUND IN REVIEW (1 Jan 2027): the server said nothing when a Bot asked for something in OpenBot
 * Desktop, so a screen listing the asks (the Computers page, a Bot's folders in its settings) read
 * folder access every two seconds for as long as it was open. Now the server says so on the
 * conversation events socket (`dataChanged` with `hostAccess`), and the list is read again then.
 *
 * Through the real socket hook, the real query factory and the real query cache; only fetch and the
 * socket's frames are stood in. TanStack Query's polls are recorded and never run, so whatever reaches
 * the screen came on the socket's word.
 */

const ORG = "default";
const BASE = `/api/v2/organizations/${ORG}`;
const HOST_ACCESS = `${BASE}/people/me/host-access`;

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

/** TanStack Query's polls, by id: recorded, never run. */
const intervals = new Map<
  number,
  { callback: TimeoutCallback; delay: number }
>();
let nextInterval = 1;

/** What the server holds: what OpenBot Desktop is asking the person. */
let pending: HostAccessPendingOperation[] = [];
let requests: string[] = [];

const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;
let originalWebSocket: typeof WebSocket;
let originalOrganization: string | undefined;
type Globals = { WebSocket: typeof WebSocket };
const globals = globalThis as unknown as Globals;

const serve = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input), "http://127.0.0.1:3010");
  requests.push(url.pathname);
  if (url.pathname === `${BASE}/deployment`)
    return NativeResponse.json({
      edition: "personal",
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
      dataChanged: ["hostAccess"],
    });
  if (url.pathname === HOST_ACCESS)
    return NativeResponse.json({
      connected: true,
      desktop: true,
      grants: [],
      pending,
    });
  return NativeResponse.json({ error: "not served" }, { status: 404 });
}) as unknown as typeof fetch;

let wasServer = true;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010" });
  // The page is in front of the person: nothing here waits for it to be.
  focusManager.setFocused(true);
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
  focusManager.setFocused(undefined);
  globalThis.fetch = originalFetch;
  globals.WebSocket = originalWebSocket;
  setCurrentOrganization(originalOrganization);
  GlobalRegistrator.unregister();
});

/** A screen that lists what OpenBot Desktop is asking, as the Computers page does. */
function Asks() {
  const host = useQuery(hostAccessQueryOptions({ showsAsks: true }));
  return (
    <ul aria-label="Waiting on OpenBot Desktop">
      {(host.data?.pending ?? []).map((ask) => (
        <li key={ask.operationId}>{ask.botId}</li>
      ))}
    </ul>
  );
}

function Page() {
  useChannelEvents();
  return <Asks />;
}

test("a Bot's ask reaches the screen listing the asks on the socket's word, with no poll", async () => {
  pending = [];
  requests = [];
  ServerSocket.opened = [];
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
  await waitFor(() =>
    expect(requests.filter((path) => path === HOST_ACCESS)).toHaveLength(1),
  );
  await act(settleReactWork);
  const list = view.getByRole("list", { name: "Waiting on OpenBot Desktop" });
  expect(list.querySelectorAll("li")).toHaveLength(0);

  // The Bot asks; the server says so on the socket, and the ask is on screen with no poll run.
  pending = [{ operationId: "op-1", kind: "read_file", botId: "bot_ops" }];
  act(() =>
    socket.say({
      changed: ["hostAccess"],
      organizationId: ORG,
      botId: "bot_ops",
    }),
  );
  await waitFor(() => expect(list.querySelectorAll("li")).toHaveLength(1));
  expect(requests.filter((path) => path === HOST_ACCESS)).toHaveLength(2);

  // The server says it sends the word, so the list is not read every couple of seconds: only about
  // once a minute, in case a word was lost.
  await waitFor(() => {
    const delays = [...intervals.values()].map(({ delay }) => delay);
    expect(delays.length).toBeGreaterThan(0);
    for (const delay of delays) expect(delay).toBeGreaterThanOrEqual(45_000);
  });
});
