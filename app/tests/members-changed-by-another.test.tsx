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
import { PeopleContextLine } from "@/components/shared-conversation/people-context-line";
import { SharedPeoplePanel } from "@/components/shared-conversation/people-panel";
import {
  type ChannelActivityEvent,
  useChannelEvents,
} from "@/lib/channels/use-channel-events";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { answerBotsList } from "./bots-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * SOMEBODY ELSE CHANGES WHO IS IN IT, WHILE A BOT IS STILL ANSWERING: everybody else's list and head
 * count follow at once, without a reload. The server tells everybody in the conversation on its
 * events socket that its members changed (`membersChanged`, as Slack's member_joined_channel and
 * Google Chat's membership events name the change), and the app reads the people and Bots again with
 * the transcript, though the reads made while a reply runs skip them. Before, the event said nothing
 * of members, and the other member's panel kept the old Bots for up to a minute, or until the reply
 * ended. Found by our own tests; a person's own add already showed at once.
 */

const CHANNEL = "members-changed-by-another";
const PRIYA = {
  userId: "priya",
  email: "priya@example.test",
  name: "Priya",
  creator: true,
};
const MARCUS = {
  userId: "marcus",
  email: "marcus@example.test",
  name: "Marcus",
  creator: false,
};
const NAMES: Record<string, string> = {
  ada: "Ada",
  grace: "Grace",
  hopper: "Hopper",
};
/** The group's Bots as the server holds them: Marcus's add, elsewhere, changes them. */
let botIds = ["ada", "grace"];
/** Ada's reply, still running: the transcript is read every moment, without its members. */
const running: GroupFixture["messages"] = [
  {
    id: "m1",
    ownerUserId: PRIYA.userId,
    agentId: null,
    text: "@Ada plan the launch",
    status: "completed",
    createdAt: new Date(Date.now() - 2_000).toISOString(),
  },
  {
    id: "m1:ada",
    ownerUserId: PRIYA.userId,
    agentId: "ada",
    text: "",
    status: "running",
    createdAt: new Date().toISOString(),
  },
];
const group = (): GroupFixture => ({
  bots: botIds.map((id) => ({ id, name: NAMES[id] ?? id })),
  people: [PRIYA, MARCUS],
  messages: running,
});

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
  say(event: ChannelActivityEvent & { memberIds: string[] }) {
    this.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(event) }),
    );
  }
}

let originalFetch: typeof fetch;
let originalWebSocket: typeof WebSocket;
type Globals = { WebSocket: typeof WebSocket };
const globals = globalThis as unknown as Globals;

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
  document.documentElement.dataset.redesign = "";
  originalFetch = globalThis.fetch;
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = ServerSocket;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    const bots = answerBotsList(url, init, {
      visible: ["ada", "grace", "hopper"].map((id) => ({
        id,
        name: NAMES[id] ?? id,
        avatarSeed: id,
        mine: true,
      })),
    });
    if (bots) return bots;
    if (url.pathname.endsWith("/deployment"))
      return Response.json({
        edition: "team",
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        sharedConversations: true,
        redesign: true,
      });
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: PRIYA.userId, role: "user", email: PRIYA.email },
      });
    if (url.pathname === conversationPath(CHANNEL))
      return Response.json({
        conversation: {
          id: CHANNEL,
          name: "Ada, Grace",
          summary: "Launch plan",
          botIds,
          threadId: "t",
          active: true,
          lastMessageAt: null,
          shared: false,
          originConversationId: null,
        },
      });
    const read = answerGroupRead(url, init, CHANNEL, group());
    if (read) return read;
    return Response.json({ people: [], nextCursor: null });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  botIds = ["ada", "grace"];
  ServerSocket.opened = [];
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  globals.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

const botRows = () =>
  [...document.querySelectorAll('ul[aria-label="Bots"] [data-bot-id]')].map(
    (row) => row.getAttribute("data-bot-id"),
  );

function Conversation() {
  useChannelEvents();
  return (
    <>
      <PeopleContextLine channelId={CHANNEL} onOpen={() => {}} />
      <SharedPeoplePanel channelId={CHANNEL} onLeft={() => {}} shared={false} />
    </>
  );
}

test("another member adds a Bot while a Bot is still answering: this member's list and head count show it at once, without a reload", async () => {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: Conversation }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await view.findByRole("button", { name: "2 people · 2 Bots" });
  expect(botRows()).toEqual(["ada", "grace"]);
  await waitFor(() => expect(ServerSocket.opened.length).toBeGreaterThan(0));
  const socket = ServerSocket.opened.at(-1) as ServerSocket;
  act(() => socket.onopen?.(new Event("open")));

  // Marcus adds Hopper from his own screen: the server holds three Bots, and tells everybody in it.
  botIds = ["ada", "grace", "hopper"];
  act(() =>
    socket.say({
      channelId: CHANNEL,
      organizationId: "default",
      memberIds: [PRIYA.userId, MARCUS.userId],
      lastMessage: null,
      lastMessageAt: null,
      lastMessageAgentId: null,
      summary: "Launch plan",
      membersChanged: true,
    }),
  );
  await waitFor(() => expect(botRows()).toEqual(["ada", "grace", "hopper"]), {
    timeout: 3_000,
  });
  expect(
    view.getByRole("button", { name: "2 people · 3 Bots" }),
  ).not.toBeNull();

  // And takes it out again.
  botIds = ["ada", "grace"];
  act(() =>
    socket.say({
      channelId: CHANNEL,
      organizationId: "default",
      memberIds: [PRIYA.userId, MARCUS.userId],
      lastMessage: null,
      lastMessageAt: null,
      lastMessageAgentId: null,
      summary: "Launch plan",
      membersChanged: true,
    }),
  );
  await waitFor(() => expect(botRows()).toEqual(["ada", "grace"]), {
    timeout: 3_000,
  });
  expect(
    view.getByRole("button", { name: "2 people · 2 Bots" }),
  ).not.toBeNull();
});
