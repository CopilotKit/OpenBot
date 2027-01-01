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
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
 * THE MESSAGE BOX BY WHERE IT IS, IN THE NEW DESIGN (prototype `syncBar`, `syncAction`).
 *
 * The real conversation screen, with the app's own query client, against a runtime and a server that
 * answer as the real ones do:
 * - the @ beside + is named for what a tag does there: "Work with another Bot" in a Bot's main chat,
 *   "Mention a Bot" in a subthread; the box says who the message goes to ("Message {Bot}");
 * - the Bot switcher is "Move subthread to another Bot" in a subthread the person drives, and is not
 *   in a main chat, a shared conversation or a subthread its Bot drives;
 * - a paused Bot is said in the box's notice zone, with Resume, which resumes it;
 * - the list `@` opens is headed with the same words as the @ (the design's `.pickHead`).
 */

const BOT = "ledger";
const BOT_NAME = "Ledger";
/** Another Bot of the person's, for a main chat's @ to offer. */
const OTHER = "atlas";
const OTHER_NAME = "Atlas";
const SINCE = "2026-12-20T00:00:00.000Z";
const LIFECYCLE = `/api/v2/organizations/default/bots/${BOT}/lifecycle`;
const RESUME = `/api/v2/organizations/default/bots/${BOT}/resume`;
const NativeResponse = globalThis.Response;
const stored: Message[] = [];

/** Whether the Bot is paused, as its lifecycle says. */
let paused = false;
let asked: string[] = [];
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

const lifecycle = () => ({
  botId: BOT,
  paused,
  pausedAt: paused ? SINCE : null,
  notify: "everything",
});

beforeAll(() => {
  GlobalRegistrator.register();
  /*
   * The `@` list opens at the caret: prompt-area measures the caret's range and draws no list for a
   * range with no box. happy-dom lays nothing out, so every range measures empty; a browser's caret
   * is a line tall. This is that line, and nothing else about layout is assumed.
   */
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
      const method = init?.method ?? "GET";
      asked.push(`${method} ${url.pathname}`);
      if (url.pathname === DEPLOYMENT_PATH)
        return NativeResponse.json({
          ...deploymentBody({ botComputers: false }),
          mainConversations: true,
          conversationBotChange: true,
        });
      if (url.pathname === LIFECYCLE) return NativeResponse.json(lifecycle());
      if (url.pathname === RESUME && method === "POST") {
        paused = false;
        return NativeResponse.json(lifecycle());
      }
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
  asked = [];
  paused = false;
  sessionStorage.clear();
  queryClient.clear();
  // The new design, drawn: what the channel route and the box's notice zone ask.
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
  Range.prototype.getBoundingClientRect = originalRect;
  GlobalRegistrator.unregister();
});

/** A conversation with the Bot, as the server lists it, the person having started it. */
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

async function open(channel: AgentChannel) {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ActiveBotProvider>
          <TooltipProvider>
            <ChannelChat channel={channel} runtimeAgentId={BOT} />
          </TooltipProvider>
        </ActiveBotProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  // The box says who the message goes to, by the Bot's name, once its Bots are read.
  await view.findByRole("textbox", { name: `Message ${BOT_NAME}` });
  await act(async () => {
    await settleReactWork();
  });
  return view;
}

const MOVE = `Move subthread from ${BOT_NAME} to another Bot`;

test("in a Bot's main chat the box messages the Bot, its @ is Work with another Bot, and there is no Move", async () => {
  const view = await open(conversation({ main: true, name: BOT_NAME }));

  // The empty chat's first view offers the same start; the box's own @ is one of them.
  const named = await view.findAllByRole("button", {
    name: "Work with another Bot",
  });
  expect(
    named.some((one) => one.getAttribute("data-slot") === "composer-mention"),
  ).toBe(true);
  expect(view.queryByRole("button", { name: "Mention a Bot" })).toBeNull();
  // A main chat is never moved to another Bot (settled: no Move on a main chat).
  expect(view.queryByRole("button", { name: MOVE })).toBeNull();
}, 20_000);

/** Type `@` in the box, as a person does, and find the list it opens. */
async function openAtList(view: Awaited<ReturnType<typeof open>>) {
  const editor = await view.findByRole("textbox", {
    name: `Message ${BOT_NAME}`,
  });
  const user = userEvent.setup({ document });
  await user.click(editor);
  await user.keyboard("@");
  return view.findByRole("listbox", { hidden: true, name: "@ suggestions" });
}

test("a main chat's @ list is headed Work with another Bot, over its Bots", async () => {
  const view = await open(conversation({ main: true, name: BOT_NAME }));

  const list = await openAtList(view);
  // The design's head over the list (`.pickHead`): the Bots it offers sit under it, by its name.
  const section = await within(list).findByRole("group", {
    hidden: true,
    name: "Work with another Bot",
  });
  expect(
    within(section).getAllByRole("option", { hidden: true }).length,
  ).toBeGreaterThan(0);
}, 20_000);

test("a subthread's @ list is headed Mention a Bot", async () => {
  const view = await open(
    conversation({ originConversationId: "ledger-main", driver: "person" }),
  );

  const list = await openAtList(view);
  await within(list).findByRole("group", {
    hidden: true,
    name: "Mention a Bot",
  });
}, 20_000);

test("in a subthread the person drives, the @ is Mention a Bot and the switcher moves the subthread", async () => {
  const view = await open(
    conversation({ originConversationId: "ledger-main", driver: "person" }),
  );

  await view.findByRole("button", { name: "Mention a Bot" });
  const move = await view.findByRole("button", { name: MOVE });
  expect(move.getAttribute("data-slot")).toBe("composer-bot");
}, 20_000);

test("the switcher is left out of a shared subthread", async () => {
  const view = await open(
    conversation({
      originConversationId: "ledger-main",
      driver: "person",
      shared: true,
    }),
  );

  await view.findByRole("button", { name: "Mention a Bot" });
  expect(view.queryByRole("button", { name: MOVE })).toBeNull();
}, 20_000);

test("a paused Bot is said in the box's notice zone, and Resume resumes it", async () => {
  paused = true;
  const view = await open(conversation({ main: true, name: BOT_NAME }));

  const notice = await view.findByRole("region", { name: "Bot paused" });
  const resume = await view.findByRole("button", { name: "Resume" });
  expect(notice.contains(resume)).toBe(true);

  await act(async () => {
    resume.click();
  });
  expect(asked).toContain(`POST ${RESUME}`);
  await waitFor(() =>
    expect(view.queryByRole("region", { name: "Bot paused" })).toBeNull(),
  );
}, 20_000);
