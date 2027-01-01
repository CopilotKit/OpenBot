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
import { transcriptHead } from "@openbot/shared/transcript-head";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { BotLookProvider } from "@/components/agents/bot-look";
import { ChannelChat } from "@/components/channels/channel-chat";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import {
  DEPLOYMENT_PATH,
  deploymentBody,
  MY_CAPABILITIES_PATH,
} from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import { settleReactWork } from "./settle-react-work";

/**
 * WHAT HEADS A CONVERSATION, IN THE NEW DESIGN: THE BOT INTRODUCES ITSELF IN ITS MAIN CHAT, NEVER IN A SUBTHREAD.
 *
 * FOUND ON STAGING (1.5, candidate 252): a subthread a Bot started opened with the Bot's big introduction (its orb,
 * its name, what it does) above its first message. The design heads a subthread with its subject, then its messages
 * (prototype `baseMessages`, `updateHeading`); only an empty main chat opens on the Bot (`mainHistory`). The web app
 * drew the introduction on every conversation with one Bot where Bots are orbs.
 *
 * The real conversation screen, with the app's own query client and Bots drawn as orbs as the new design draws them,
 * against a runtime and a server that answer as the real ones do.
 */

const BOT = "ledger";
const BOT_NAME = "Ledger";
const SINCE = "2026-12-20T00:00:00.000Z";
const NativeResponse = globalThis.Response;
/** What the thread has stored: its history, as the runtime replays it. */
let stored: Message[] = [];
let originalFetch: typeof fetch;
let originalSocket: typeof WebSocket;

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
  GlobalRegistrator.register();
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
      if (url.pathname === DEPLOYMENT_PATH)
        return NativeResponse.json({
          ...deploymentBody({ botComputers: false }),
          mainConversations: true,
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
      const bots = answerBotsList(url, init, {
        visible: [
          {
            id: BOT,
            name: BOT_NAME,
            avatarSeed: BOT,
            mine: true,
            roleDescription: "Closes the books each month",
          },
        ],
      });
      if (bots) return bots;
      if (url.pathname === botPath(BOT))
        return NativeResponse.json({
          bot: {
            id: BOT,
            name: BOT_NAME,
            visibility: "private",
            canManage: true,
          },
        });
      if (url.pathname === botComponentsPath(BOT))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname === botGrantsPath(BOT)) return botGrantsResponse();
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/voice-sessions$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/(activity|signal-busy)$/.test(
          url.pathname,
        )
      )
        return new NativeResponse(null, { status: 204 });
      if (
        /^\/api\/v2\/organizations\/default\/people\/me\/approval-modes\/[^/]+$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({ asksEveryStep: false });
      return NativeResponse.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: () => undefined },
  );
});

beforeEach(() => {
  stored = [];
  sessionStorage.clear();
  queryClient.clear();
  // The new design, drawn: what the channel route asks.
  document.documentElement.setAttribute("data-redesign", "");
  queryClient.setQueryData(deploymentKeys.redesign("default"), true);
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
  GlobalRegistrator.unregister();
});

/** A conversation with the Bot, as the server lists it. */
function conversation(shape: Partial<AgentChannel>): AgentChannel {
  const channel: AgentChannel = {
    id: "ledger-chat",
    name: "Quarter close",
    agentIds: [BOT],
    threadId: "thread",
    active: true,
    lastMessageAt: SINCE,
    ...shape,
  };
  queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: SINCE,
            pinned: false,
            lastReadAt: null,
            canRename: true,
          } satisfies ChannelSummary,
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  return channel;
}

function open(channel: AgentChannel) {
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ActiveBotProvider>
          <TooltipProvider>
            {/* Bots as orbs, as the new design draws them: where the introduction was drawn. */}
            <BotLookProvider value="orb">
              <ChannelChat channel={channel} runtimeAgentId={BOT} />
            </BotLookProvider>
          </TooltipProvider>
        </ActiveBotProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

test("a subthread a Bot started opens on its messages, under its own name, with no introduction of the Bot", async () => {
  stored = [
    {
      id: "bot-first",
      role: "assistant",
      content: "I'm reconciling the March accounts and will report back here.",
    },
  ];
  const view = open(
    conversation({
      originConversationId: "ledger-main",
      driver: "bot",
      name: "Reconcile March",
    }),
  );
  // Its messages, in the transcript named for the subthread.
  await view.findByText(
    "I'm reconciling the March accounts and will report back here.",
  );
  expect(view.getByLabelText("Subthread, Reconcile March")).toBeTruthy();
  await act(async () => {
    await settleReactWork();
  });
  // No introduction and no first view: nothing heads it named for the Bot.
  expect(view.queryByRole("heading", { name: BOT_NAME })).toBeNull();
  expect(view.queryByText("Closes the books each month")).toBeNull();
}, 20_000);

test("a Bot's empty main chat still opens on the Bot", async () => {
  const view = open(conversation({ main: true, name: BOT_NAME }));
  await view.findByRole("heading", { name: BOT_NAME });
  expect(view.getByLabelText(`Chat with ${BOT_NAME}`)).toBeTruthy();
}, 20_000);

test("the rule, on the fields the server sends for each place a conversation sits", () => {
  // Where the new design's main chats are off: today's screen, the Bot's introduction.
  expect(transcriptHead(null, true)).toBe("bot-intro");
  // A main chat: its first view while empty, then the introduction above its first message.
  expect(transcriptHead({ main: true, originConversationId: null }, true)).toBe(
    "bot-first-view",
  );
  expect(transcriptHead({ main: true }, false)).toBe("bot-intro");
  // A subthread a Bot started: nothing, before its first message too, and after the person took it over.
  const byBot = { main: false, originConversationId: "m", driver: "bot" };
  expect(transcriptHead(byBot, false)).toBe("none");
  expect(transcriptHead(byBot, true)).toBe("none");
  expect(
    transcriptHead({ ...byBot, driver: "person", tookOver: true }, true),
  ).toBe("none");
  // A subthread the person started: a new subthread's first view while empty, then nothing.
  const byPerson = { originConversationId: "m", driver: "person" };
  expect(transcriptHead(byPerson, true)).toBe("subthread-first-view");
  expect(transcriptHead(byPerson, false)).toBe("none");
  // Today's conversations, a group among them: the Bot's introduction, as today.
  expect(
    transcriptHead({ main: false, originConversationId: null }, false),
  ).toBe("bot-intro");
});
