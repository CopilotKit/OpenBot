import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { GroupChat } from "@/components/channels/group-chat";
import {
  FollowRunContext,
  RejoinWaitsContext,
} from "@/components/channels/use-shared-turn-streams";
import {
  type ChannelActivityEvent,
  useChannelEvents,
} from "@/lib/channels/use-channel-events";
import type { followRun } from "@/lib/live/run-stream";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Taken out of a shared conversation while it is open, as the server now says it: at once, on the
 * conversation events socket, `deleted` to the person taken out alone (Slack's `channel_left`). The
 * page stays where it is and says she no longer has access, as Slack and Google Docs switch the open
 * view, rather than moving her away as a deleted plain conversation does. And it leaves the reply it
 * was following live: the run's stream is checked only when it is joined, so the page leaving it is
 * the only cut. Found in the shared conversations end-to-end run, 16 Dec 2026.
 */
const CHANNEL = "shared-taken-out-frame";
const MORGAN = {
  userId: "morgan",
  email: "morgan@example.test",
  name: "Morgan Reyes",
  creator: true,
};
const INES = {
  userId: "ines",
  email: "ines@example.test",
  name: "Ines Duarte",
  creator: false,
};
const group: GroupFixture = {
  bots: [{ id: "courier", name: "Courier" }],
  people: [MORGAN, INES],
  messages: [
    {
      id: "m1",
      ownerUserId: MORGAN.userId,
      agentId: null,
      text: "@Courier draft the note",
      status: "completed",
      createdAt: "2026-12-16T09:00:00Z",
    },
    {
      id: "m1:courier",
      ownerUserId: MORGAN.userId,
      agentId: "courier",
      text: "Drafting",
      status: "running",
      runId: "r1",
      createdAt: "2026-12-16T09:00:01Z",
    },
  ],
};
let takenOut = false;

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
  say(event: ChannelActivityEvent) {
    this.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(event) }),
    );
  }
}

/** The fake gateway: each run followed, and whether the page left it. */
const followed: { left: boolean }[] = [];
const fakeFollow: typeof followRun = () => {
  const entry = { left: false };
  followed.push(entry);
  return () => {
    entry.left = true;
  };
};

let originalFetch: typeof fetch;
let originalWebSocket: typeof WebSocket;
type Globals = { WebSocket: typeof WebSocket };
const globals = globalThis as unknown as Globals;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = ServerSocket;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: INES.userId, role: "user", email: INES.email },
      });
    if (takenOut && url.pathname.startsWith(conversationPath(CHANNEL)))
      return problem(
        404,
        "Couldn't find that conversation.",
        "CONVERSATION_NOT_FOUND",
      );
    if (url.pathname === conversationPath(CHANNEL, "/join-tokens"))
      return Response.json(
        {
          joinToken: "token-1",
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          threadId: "t-courier",
          runId: null,
          realtime: {
            clientUrl: "/api/intelligence/client",
            topic: "thread:t-courier",
          },
        },
        { status: 201 },
      );
    const read = answerGroupRead(input, init, CHANNEL, group);
    if (read) return read;
    const bots = answerBotsList(url, init, {
      visible: [{ id: "courier", name: "Courier", avatarSeed: "courier" }],
    });
    if (bots) return bots;
    const approvals = approvalInboxResponse(url.pathname, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    if (approvals) return approvals;
    return Response.json({ error: "not served" }, { status: 404 });
  }) as typeof fetch;
});
afterAll(async () => {
  cleanup();
  queryClient.clear();
  await settleReactWork();
  globalThis.fetch = originalFetch;
  globals.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

function Shell() {
  useChannelEvents();
  return <Outlet />;
}

test("told on the socket she was taken out, the open page stays, says she no longer has access, and leaves the live reply", async () => {
  const root = createRootRoute({ component: Shell });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <p>Your conversations</p>,
  });
  const conversation = createRoute({
    getParentRoute: () => root,
    path: "/group/$channelId",
    component: () => (
      <FollowRunContext.Provider value={fakeFollow}>
        <RejoinWaitsContext.Provider value={[20, 20]}>
          <GroupChat channelId={CHANNEL} shared />
        </RejoinWaitsContext.Provider>
      </FollowRunContext.Provider>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([home, conversation]),
    history: createMemoryHistory({ initialEntries: [`/group/${CHANNEL}`] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await view.findByText("@Courier draft the note");
  await waitFor(() => expect(followed.length).toBe(1));
  await waitFor(() => expect(ServerSocket.opened.length).toBeGreaterThan(0));
  const socket = ServerSocket.opened.at(-1) as ServerSocket;
  act(() => socket.onopen?.(new Event("open")));

  takenOut = true;
  act(() =>
    socket.say({
      channelId: CHANNEL,
      lastMessage: null,
      lastMessageAt: null,
      lastMessageAgentId: null,
      deleted: true,
      shared: true,
    }),
  );

  await waitFor(
    () =>
      expect(
        view.container.querySelector("[data-slot=access-lost]"),
      ).toBeTruthy(),
    { timeout: 3000 },
  );
  // Still on the conversation's address: told, not moved.
  expect(router.state.location.pathname).toBe(`/group/${CHANNEL}`);
  expect(view.queryByText("Your conversations")).toBeNull();
  // The reply she was following live is left, and what was read before is not kept on screen.
  expect(followed.every((run) => run.left)).toBe(true);
  expect(view.queryByText("@Courier draft the note")).toBeNull();
});
