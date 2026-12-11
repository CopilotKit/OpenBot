import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { UserPreferences } from "@openbot/shared/user-preferences";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { authKeys } from "@/lib/auth/queries";
import {
  type ChannelActivityEvent,
  useChannelEvents,
} from "@/lib/channels/use-channel-events";
import { deploymentKeys } from "@/lib/deployment/queries";
import { HEARD_MOMENT_EVERY_MS, nudgeMoment } from "@/lib/notices";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * A BOT'S REPLY HEARD IN EVERY TAB DOES NOT READ THE PREFERENCES IN EVERY TAB. A nudge (Star on
 * GitHub) can come due after a win, and the server says when, on the person's preferences. The app
 * read them 1.5 s after every Bot reply and every turn's end, heard on the conversation socket, in
 * every open tab, hidden ones too: a busy day is hundreds of reads per tab for a card shown once.
 *
 * Now a moment heard on the socket reads only from a tab the person can see, and at most once every
 * five minutes across the browser's tabs. A copied answer, which the person did here, still reads at
 * once.
 */

const PREFERENCES = "/people/me/preferences";
const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;
let reads = 0;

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
  say(event: ChannelActivityEvent) {
    this.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(event) }),
    );
  }
}

const preferences = (): UserPreferences => ({
  messageListEmphasis: "thread",
  selfHostBannerDismissed: true,
  dismissedNotices: [],
  noticesDue: [],
  narration: null,
  skin: "openbot",
  proactive: "on",
});

let originalWebSocket: typeof WebSocket;
let visibility: DocumentVisibilityState = "visible";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010" });
  setCurrentOrganization("default");
  originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = ServerSocket as unknown as typeof WebSocket;
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://127.0.0.1:3010");
    if (url.pathname.endsWith(PREFERENCES)) {
      reads++;
      return NativeResponse.json(preferences());
    }
    return NativeResponse.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
});
beforeEach(() => {
  window.localStorage.clear();
  reads = 0;
  visibility = "visible";
  // The personal edition, the person and their preferences loaded, the nudge not answered.
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "alice",
    email: "alice@example.com",
    role: "user",
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    edition: "personal",
  });
  queryClient.setQueryData(
    userPreferencesQueryOptions("alice").queryKey,
    preferences(),
  );
});
afterEach(async () => {
  cleanup();
  setSystemTime();
  await settleReactWork();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

/**
 * A moment after the real clock, a day on from the last test's: the preferences were put in the
 * cache at real time, and a clock set before that would find them fresher than now and read nothing;
 * and the last test's reads, which this tab remembers, are long past.
 */
let days = 0;
const later = () => Date.now() + ++days * 86_400_000;

/** One moment heard on the socket at `at`, and its read, if it makes one, answered. */
async function heardAt(at: number) {
  setSystemTime(new Date(at));
  nudgeMoment(queryClient, { heard: true });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await settleReactWork();
  });
}

test("a Bot reply every thirty seconds for an hour reads the preferences once every five minutes, not 120 times", async () => {
  const start = later();
  for (let reply = 0; reply < 120; reply++)
    await heardAt(start + reply * 30_000);
  expect(reads).toBe(3_600_000 / HEARD_MOMENT_EVERY_MS);
});

test("a tab the person can't see reads nothing for what it hears, and one they come back to reads again", async () => {
  const start = later();
  visibility = "hidden";
  for (let reply = 0; reply < 20; reply++)
    await heardAt(start + reply * 60_000);
  expect(reads).toBe(0);
  visibility = "visible";
  await heardAt(start + 21 * 60_000);
  expect(reads).toBe(1);
});

test("another tab's read for the same moment counts: this one does not read again", async () => {
  const start = later();
  // What another tab of this browser keeps when it reads.
  window.localStorage.setItem(
    "openbot-nudge-heard-read-at",
    String(start - 60_000),
  );
  await heardAt(start);
  expect(reads).toBe(0);
  await heardAt(start + HEARD_MOMENT_EVERY_MS);
  expect(reads).toBe(1);
});

test("a copied answer, which the person did here, still reads at once", async () => {
  const start = later();
  await heardAt(start);
  expect(reads).toBe(1);
  setSystemTime(new Date(start + 1_000));
  nudgeMoment(queryClient);
  await waitFor(() => expect(reads).toBe(2));
});

test("Bot replies heard on the conversation socket read the preferences once, not once each", async () => {
  setSystemTime(new Date(later()));
  ServerSocket.opened = [];
  function Tab() {
    useChannelEvents();
    return null;
  }
  const router = createRouter({
    routeTree: createRootRoute({ component: Tab }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(ServerSocket.opened).toHaveLength(1));
  const socket = ServerSocket.opened[0] as ServerSocket;
  const reply = (at: string): ChannelActivityEvent => ({
    channelId: "plan",
    lastMessage: "Here is the plan.",
    lastMessageAt: at,
    lastMessageAgentId: "researcher",
  });
  act(() => socket.say(reply("2026-12-01T09:00:00.000Z")));
  await waitFor(() => expect(reads).toBe(1), { timeout: 3_000 });
  act(() => socket.say(reply("2026-12-01T09:00:05.000Z")));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  });
  expect(reads).toBe(1);
}, 10_000);
