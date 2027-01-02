import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import { ConversationOptions } from "@/components/main-chat/conversation-options";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import { UndoProvider } from "@/components/redesign-shell/subthread-list/undo-toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { authKeys } from "@/lib/auth/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { forgetThePage } from "@/lib/page-memory";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import {
  DEPLOYMENT_PATH,
  deploymentBody,
  MY_CAPABILITIES_PATH,
} from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import { answerGroupRead, conversationPath } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A SUBTHREAD'S PARTICIPANTS (the design's `teamContent`, from Subthread options).
 *
 * The real conversation screen and its real Subthread options, with the app's own query client and
 * router, against a server that answers as the real one does:
 * - Participants lists the Bots in the subthread, each with "Mention in this subthread", and after
 *   them "Mention a Bot", with "Only this subthread is shared.";
 * - a Bot's row puts that Bot in the message box, as a pick from its @ list does;
 * - "Mention a Bot" opens the box's @ list; a Bot picked there and sent is added to this subthread
 *   (its members) and the message goes there, never to that Bot's own main chat;
 * - a Bot in the subthread the person can't use (no longer shared with them) is never offered.
 */

const BOT = "ledger";
const BOT_NAME = "Ledger";
/** Another of the person's Bots, not in the subthread. */
const OTHER = "atlas";
const OTHER_NAME = "Atlas";
/** A Bot in the subthread that the person can no longer use. */
const GONE = "gone";
const SUB = "ledger-sub";
const MAIN = "ledger-main";
const SINCE = "2026-12-20T00:00:00.000Z";
const NativeResponse = globalThis.Response;
const stored: Message[] = [];

let writes: { method: string; path: string; body: unknown }[] = [];
/** Adding a Bot to the subthread is never answered: the page goes while it is out. */
let addingHangs = false;
let originalFetch: typeof fetch;
let originalSocket: typeof WebSocket;
let originalRect: typeof Range.prototype.getBoundingClientRect;

class QuietSocket {
  static readonly OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  send() {}
  close() {}
}

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
  // The `@` list opens at the caret, which happy-dom measures as nothing; a browser's is a line tall.
  originalRect = Range.prototype.getBoundingClientRect;
  const caret = { x: 8, y: 8, top: 8, left: 8, width: 1, height: 16 };
  Range.prototype.getBoundingClientRect = () =>
    ({ ...caret, right: 9, bottom: 24, toJSON: () => caret }) as DOMRect;
  originalFetch = globalThis.fetch;
  originalSocket = globalThis.WebSocket;
  globalThis.WebSocket = QuietSocket as unknown as typeof WebSocket;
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
      if (method !== "GET")
        writes.push({
          method,
          path: url.pathname,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
      if (url.pathname === DEPLOYMENT_PATH)
        return NativeResponse.json({
          ...deploymentBody({ botComputers: false }),
          mainConversations: true,
          conversationBotChange: true,
        });
      if (url.pathname.endsWith("/lifecycle"))
        return NativeResponse.json({
          botId: BOT,
          paused: false,
          pausedAt: null,
          notify: "everything",
        });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect"))
        return sse([
          { type: "RUN_STARTED", threadId: "thread", runId: "join" },
          { type: "MESSAGES_SNAPSHOT", messages: stored },
          { type: "RUN_FINISHED", threadId: "thread", runId: "join" },
        ]);
      if (url.pathname.match(/\/threads\/[^/]+\/messages$/))
        return NativeResponse.json({ messages: stored });
      // The person's Bots: Ledger and Atlas. Not the one that left their list.
      const bots = answerBotsList(url, init, {
        visible: [
          { id: BOT, name: BOT_NAME, avatarSeed: BOT, mine: true },
          { id: OTHER, name: OTHER_NAME, avatarSeed: OTHER, mine: true },
        ],
      });
      if (bots) return bots;
      if (url.pathname === botPath(BOT))
        return NativeResponse.json({
          bot: {
            id: BOT,
            name: BOT_NAME,
            visibility: "public",
            canManage: true,
          },
        });
      if (url.pathname === botComponentsPath(BOT))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname === botGrantsPath(BOT)) return botGrantsResponse();
      // Adding a Bot to the subthread, and the message sent there, as the API answers them.
      if (url.pathname === conversationPath(SUB, "/bots") && method === "POST")
        return addingHangs
          ? new Promise<Response>(() => {})
          : new NativeResponse(null, { status: 204 });
      if (
        url.pathname === conversationPath(SUB, "/messages") &&
        method === "POST"
      )
        return NativeResponse.json(
          { id: (JSON.parse(String(init?.body)) as { id: string }).id },
          { status: 202 },
        );
      const group = answerGroupRead(url, init, SUB, {
        bots: [
          { id: BOT, name: BOT_NAME },
          { id: OTHER, name: OTHER_NAME },
        ],
        people: [],
        messages: [],
      });
      if (group) return group;
      if (url.pathname.endsWith("/routines"))
        return NativeResponse.json({ routines: [] });
      if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (/\/conversations\/[^/]+\/voice-sessions$/.test(url.pathname))
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/people\/me\/approval-modes\/[^/]+$/.test(url.pathname))
        return NativeResponse.json({ asksEveryStep: false });
      return NativeResponse.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: () => undefined },
  );
});

beforeEach(() => {
  writes = [];
  addingHangs = false;
  sessionStorage.clear();
  localStorage.clear();
  queryClient.clear();
  document.documentElement.setAttribute("data-redesign", "");
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-redesign");
});
afterAll(async () => {
  await settleReactWork();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalSocket;
  Range.prototype.getBoundingClientRect = originalRect;
  await GlobalRegistrator.unregister();
});

/** A subthread of Ledger's the person started and drives, with the Bots given. */
function subthread(agentIds: string[]): AgentChannel {
  const channel: AgentChannel = {
    id: SUB,
    name: "Quarter close",
    agentIds,
    threadId: "thread",
    active: true,
    lastMessageAt: SINCE,
    originConversationId: MAIN,
    driver: "person",
  };
  const summary = {
    ...channel,
    summary: null,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: SINCE,
    pinned: false,
    lastReadAt: null,
    canRename: true,
  } satisfies ChannelSummary;
  const page: InfiniteData<ChannelPage> = {
    pages: [{ channels: [summary], nextCursor: null }],
    pageParams: [""],
  };
  queryClient.setQueryData(channelKeys.list(), page);
  queryClient.setQueryData(channelKeys.byBot(BOT), page);
  queryClient.setQueryData(channelKeys.detail(SUB), channel);
  queryClient.setQueryData(deploymentKeys.redesign("default"), true);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    mainConversations: true,
    conversationBotChange: true,
  } satisfies DeploymentCapabilities);
  return channel;
}

/** The subthread's screen: its head's Subthread options, its conversation, and the side panel. */
async function open(channel: AgentChannel) {
  const root = createRootRoute({
    component: () => (
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ActiveBotProvider>
          <TooltipProvider>
            <ShellProvider>
              <SidePanelProvider>
                <UndoProvider>
                  <ConversationOptions
                    bot={{ id: BOT, name: BOT_NAME }}
                    channel={channel}
                  />
                  <ChannelChat channel={channel} runtimeAgentId={BOT} />
                  <SidePanelHost />
                  <Outlet />
                </UndoProvider>
              </SidePanelProvider>
            </ShellProvider>
          </TooltipProvider>
        </ActiveBotProvider>
      </CopilotKitProvider>
    ),
  });
  const at = (path: string) =>
    createRoute({ path, getParentRoute: () => root, component: () => null });
  const router = createRouter({
    routeTree: root.addChildren([
      at("/channel/$channelId"),
      at("/group/$channelId"),
    ]),
    history: createMemoryHistory({ initialEntries: [`/channel/${SUB}`] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await view.findByRole("textbox", { name: `Message ${BOT_NAME}` });
  await act(async () => {
    await settleReactWork();
  });
  return { view, router };
}

/** Subthread options, then Participants: the panel it opens. */
async function participants(view: Awaited<ReturnType<typeof open>>["view"]) {
  fireEvent.click(
    await view.findByRole("button", { name: "Conversation options" }),
  );
  const menu = await view.findByRole("menu", { name: "Subthread options" });
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Participants" }));
  return view.findByRole("complementary", { name: "Participants" });
}

/** The Bots the panel offers, by id, in its order. */
function offered(panel: HTMLElement) {
  return [...panel.querySelectorAll("[data-bot-id]")].map((row) =>
    row.getAttribute("data-bot-id"),
  );
}

test("Participants lists the subthread's Bots to mention there, and Mention a Bot adds another to this subthread only", async () => {
  const { view, router } = await open(signedIn(subthread([BOT])));

  const panel = await participants(view);
  await waitFor(() => expect(offered(panel)).toEqual([BOT]));
  const ledger = within(panel).getByRole("button", {
    name: `${BOT_NAME} Mention in this subthread`,
  });
  within(panel).getByRole("button", {
    name: "Mention a Bot Only this subthread is shared.",
  });

  // A Bot's row closes the panel and puts that Bot in the box, as a pick from its @ list does.
  fireEvent.click(ledger);
  await waitFor(() =>
    expect(
      view.queryByRole("complementary", { name: "Participants" }),
    ).toBeNull(),
  );
  const box = await view.findByRole("textbox", { name: `Message ${BOT_NAME}` });
  await waitFor(() => expect(box.textContent).toContain(BOT_NAME));

  /*
   * Mention a Bot starts an @ in the box, with the caret after it, as "Work with another Bot" does
   * (the same hand-off, whose list opening in a real browser work-with-browser.test.tsx holds). The
   * person goes on typing the Bot's name, and its @ list offers it.
   */
  fireEvent.click(
    within(await participants(view)).getByRole("button", {
      name: "Mention a Bot Only this subthread is shared.",
    }),
  );
  await waitFor(() => expect(box.textContent?.trimEnd()).toEndWith("@"));
  await waitFor(() => expect(box.contains(document.activeElement)).toBe(true));
  const user = userEvent.setup({ document });
  await user.keyboard(OTHER_NAME.slice(0, 2));
  const list = await view.findByRole("listbox", {
    hidden: true,
    name: "@ suggestions",
  });
  await user.click(
    await within(list).findByRole("option", {
      hidden: true,
      name: new RegExp(OTHER_NAME),
    }),
  );
  await view.findByText(`Add to this subthread`, { exact: false });
  await user.keyboard("compare the two{Enter}");

  // Send adds Atlas to this subthread, then sends there: nothing goes to any Bot's main chat.
  // What changes who is in a conversation, and what is said in one (the screen's own reads aside).
  const sent = () =>
    writes.filter(({ path }) =>
      /\/conversations\/[^/]+\/(bots|messages)$/.test(path),
    );
  await waitFor(() =>
    expect(sent().map(({ method, path }) => `${method} ${path}`)).toEqual([
      `POST ${conversationPath(SUB, "/bots")}`,
      `POST ${conversationPath(SUB, "/messages")}`,
    ]),
  );
  expect(sent()[0]?.body).toEqual({ botId: OTHER });
  expect(
    writes.some(({ path }) => path.startsWith(conversationPath(MAIN))),
  ).toBe(false);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(`/group/${SUB}`),
  );
  // The server has it: nothing of it is left kept in the browser.
  expect(keptOnTheirWay()).toEqual([]);
}, 30_000);

/** What the browser keeps of messages on their way (kept-first-message.ts), anywhere it keeps them. */
const keptOnTheirWay = () =>
  [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter((key) =>
    key.includes("unsent"),
  );

/*
 * A MESSAGE THAT ADDS A BOT IS KEPT FROM THE PRESS, as every message typed in a conversation is.
 * Found in the 1.5 putback review: the request adding the Bot goes first, and while it was out only
 * the box's draft held the words, which Send had emptied. A reload then lost them.
 */
/** The subthread, as the signed-in person: what the browser keeps of a message is theirs. */
function signedIn(channel: AgentChannel) {
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "me",
    role: "user",
    email: "me@example.test",
  });
  return channel;
}

test("a message that adds a Bot to the subthread is back in the box when the page went while the Bot was being added", async () => {
  addingHangs = true;
  const first = await open(signedIn(subthread([BOT])));
  const user = userEvent.setup({ document });
  await user.click(
    await first.view.findByRole("textbox", { name: `Message ${BOT_NAME}` }),
  );
  await user.keyboard("@At");
  await user.click(
    await first.view.findByRole("option", {
      hidden: true,
      name: new RegExp(OTHER_NAME),
    }),
  );
  await first.view.findByText(`Add to this subthread`, { exact: false });
  await user.keyboard("compare the two{Enter}");
  await waitFor(() =>
    expect(writes.map(({ method, path }) => `${method} ${path}`)).toContain(
      `POST ${conversationPath(SUB, "/bots")}`,
    ),
  );

  // Kept from the press, while the Bot is being added.
  expect(keptOnTheirWay()).not.toEqual([]);
  // The page goes while the Bot is being added, and the subthread is opened again.
  first.view.unmount();
  forgetThePage();
  queryClient.clear();
  addingHangs = false;
  const next = await open(signedIn(subthread([BOT])));
  const box = await next.view.findByRole("textbox", {
    name: `Message ${BOT_NAME}`,
  });
  await waitFor(() => expect(box.textContent).toContain("compare the two"));
  // Put back, never sent by itself.
  expect(
    writes.filter(({ path }) => path === conversationPath(SUB, "/messages")),
  ).toEqual([]);
}, 30_000);

test("a Bot in the subthread the person can't use is never offered in its Participants", async () => {
  const { view } = await open(subthread([BOT, GONE]));

  const panel = await participants(view);
  await waitFor(() => expect(offered(panel)).toEqual([BOT]));
  expect(panel.textContent).not.toContain(GONE);
}, 30_000);
