import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type InfiniteData,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { getGetConversationUrl } from "@/lib/api/generated/conversations/conversations";
import { resetHeldBusy } from "@/lib/channels/held-busy";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  type ChannelWork,
  channelKeys,
  channelQueryOptions,
} from "@/lib/channels/queries";
import {
  applyChannelWork,
  applyToRoster,
  type ChannelActivityEvent,
} from "@/lib/channels/use-channel-events";
import {
  askTimes,
  LIVENESS_ANSWER_MS,
  QUIET_RUN_MS,
  quietRunPeriod,
  RUN_ENDING_RETRY_MS,
  UNANSWERED_RETRY_MS,
} from "@/lib/copilot/quiet-run";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { DEPLOYMENT_PATH, MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A TURN THE SERVER CARRIES ON ENDS HERE WHEN IT ENDS THERE, WHATEVER THE SOCKET SAID.
 *
 * Found on OpenBot Cloud (Sofía, 2026-12-11). A Bot asked for Notion; once she connected it the
 * server carried the Bot on in a run of its own (carryOnConversation), and the conversation's work
 * said so. The run answered in 22 seconds and the server let go of the turn. Her conversation went on
 * saying the Bot was working for as long as she looked: the answer folded into its steps as if still
 * being written, and "try now", typed meanwhile, never sent. The page had asked the server every few
 * seconds whether a run was going and heard no each time, but the only thing that ended the turn here
 * was the socket's word that the work was over, and that word never took.
 *
 * End to end in the app, as the conversation's route draws it: the conversation read from the server
 * (`channelQueryOptions`), the real conversation screen and the CopilotKit core, against a runtime that
 * answers as the real one does. The socket's words are what its handler writes into that read.
 */

const BOT = "carried-bot";
const CHANNEL = "carried-channel";
const THREAD = "carried-thread";
const NativeResponse = globalThis.Response;
const encoder = new TextEncoder();
setCurrentOrganization("default");

const ASKED = "can you find the notion doc dave made about arcade?";
const CONNECT = "I can't search your Notion yet. The card above connects it.";
const SEARCHING = "Searching your Notion now.";
const FOUND = "I found it: Arcade.dev and OpenBot, a partnership wish list.";
const STEER = "try now";
const STEERED = "Trying again now.";

/** The conversation's work while the server carries the person's turn on. */
const CARRYING: ChannelWork[] = [
  {
    kind: "turn",
    key: "turn-1",
    botId: BOT,
    botName: "Personal Assistant",
    since: "2026-12-11T00:05:54.000Z",
  } as never,
];

let runs: RunAgentInput[] = [];
/** The thread as the server has stored it. */
let stored: Message[] = [];
/** How each run ended, as the server keeps it. */
let endings = new Map<string, "succeeded" | "failed">();
let lastRun: string | null = null;
/** What the conversation waits on, as the server would read it now. */
let serverWork: ChannelWork[] = [];
/** How many times the page read the conversation from the server. */
let conversationReads = 0;
/** The messages typed mid-turn the server holds for the Bot's next step, by id. */
let midTurn = new Map<
  string,
  { text: string; state: "waiting" | "returned" }
>();
/** The run live on the thread: its events so far, and the joins following it. */
let live: {
  runId: string;
  events: unknown[];
  followers: Set<ReadableStreamDefaultController<Uint8Array>>;
} | null = null;
let originalFetch: typeof fetch;

const frame = (event: unknown) =>
  encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}
const said = (messageId: string, text: string) => [
  { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
  { type: "TEXT_MESSAGE_CONTENT", messageId, delta: text },
  { type: "TEXT_MESSAGE_END", messageId },
];

/** A join: the thread so far, then the live run's events as they come until it ends; or the last run. */
function connect(): Response {
  if (!live) {
    const runId = lastRun ?? "join";
    return sse([
      { type: "RUN_STARTED", threadId: THREAD, runId },
      { type: "MESSAGES_SNAPSHOT", messages: stored },
      { type: "RUN_FINISHED", threadId: THREAD, runId },
    ]);
  }
  const following = live;
  return new NativeResponse(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          frame({
            type: "RUN_STARTED",
            threadId: THREAD,
            runId: following.runId,
          }),
        );
        controller.enqueue(
          frame({ type: "MESSAGES_SNAPSHOT", messages: stored }),
        );
        for (const event of following.events) controller.enqueue(frame(event));
        following.followers.add(controller);
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}
function emit(event: unknown) {
  if (!live) throw new Error("No run is live");
  live.events.push(event);
  for (const follower of live.followers) {
    try {
      follower.enqueue(frame(event));
    } catch {
      live.followers.delete(follower);
    }
  }
}
function endLive() {
  if (!live) return;
  const followers = live.followers;
  lastRun = live.runId;
  live = null;
  for (const follower of followers) {
    try {
      follower.close();
    } catch {
      // Let go of already.
    }
  }
}

const CONVERSATION_PATH = new URL(
  getGetConversationUrl("default", CHANNEL),
  "http://localhost",
).pathname;
const CONVERSATIONS = "/api/v2/organizations/default/conversations";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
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
      const request = input instanceof Request ? input : new Request(url, init);
      const method = (init?.method ?? request.method ?? "GET").toUpperCase();
      const path = url.pathname;
      if (path.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (path.endsWith("/connect")) return connect();
      if (path.endsWith("/run")) {
        const body = RunAgentInputSchema.parse(await request.json());
        runs.push(body);
        endings.set(body.runId, "succeeded");
        lastRun = body.runId;
        return sse([
          { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
          ...said(`reply-${runs.length}`, STEERED),
          { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
        ]);
      }
      if (path.match(/\/threads\/[^/]+\/messages$/))
        return NativeResponse.json({ messages: stored });
      // The conversation, as the server reads it now: its work among it.
      if (path === CONVERSATION_PATH && method === "GET") {
        conversationReads += 1;
        return NativeResponse.json({
          conversation: {
            id: CHANNEL,
            name: "Notion",
            botIds: [BOT],
            threadId: THREAD,
            active: true,
            lastMessageAt: "2026-12-11T00:04:47.000Z",
            work: serverWork,
          },
        });
      }
      if (path === `${CONVERSATIONS}/${CHANNEL}/join-tokens`)
        return NativeResponse.json(
          {
            joinToken: "jt",
            expiresAt: "2026-12-11T00:30:00.000Z",
            threadId: THREAD,
            runId: live?.runId ?? null,
            realtime: { clientUrl: "ws://localhost/client", topic: "thread" },
          },
          { status: 201 },
        );
      const ran = path.match(
        new RegExp(`^${CONVERSATIONS}/${CHANNEL}/runs/([^/]+)$`),
      );
      if (ran) {
        const runId = decodeURIComponent(ran[1] ?? "");
        const outcome = endings.get(runId);
        if (outcome)
          return NativeResponse.json({
            run: { id: runId, outcome, endedAt: "2026-12-11T00:06:17.000Z" },
          });
        if (live?.runId === runId)
          return NativeResponse.json({
            run: { id: runId, outcome: null, endedAt: null },
          });
        return NativeResponse.json(
          {
            type: "https://open.bot/errors/conversation-run-not-found",
            title: "Run not found.",
            status: 404,
            detail: "Couldn't find that run in this conversation.",
            code: "CONVERSATION_RUN_NOT_FOUND",
            category: "not_found",
            retryable: false,
          },
          {
            status: 404,
            headers: { "content-type": "application/problem+json" },
          },
        );
      }
      if (path === DEPLOYMENT_PATH)
        return NativeResponse.json({
          generativeUi: true,
          selfHostBanner: false,
          localEvaluation: true,
          edition: "team",
          midTurnMessages: true,
        });
      // A message typed mid-turn, held for the Bot's next step; and taken back, unread.
      if (path === `${CONVERSATIONS}/${CHANNEL}/mid-turn-messages`) {
        const { id, text } = JSON.parse(String(init?.body)) as {
          id: string;
          text: string;
        };
        midTurn.set(id, { text, state: "waiting" });
        return NativeResponse.json(
          { message: { id, state: "waiting" } },
          { status: 202 },
        );
      }
      const withdraw = path.match(/\/mid-turn-messages\/([^/]+)\/withdraw$/);
      if (withdraw) {
        const id = decodeURIComponent(withdraw[1] ?? "");
        const held = midTurn.get(id);
        if (held) held.state = "returned";
        return NativeResponse.json({ message: { id, state: "returned" } });
      }
      const bots = answerBotsList(url, init, { visible: [] });
      if (bots) return bots;
      if (path === botPath(BOT))
        return NativeResponse.json({
          bot: { id: BOT, visibility: "public", canManage: true },
        });
      if (path === botComponentsPath(BOT)) return botComponentsResponse();
      if (path === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (path === botGrantsPath(BOT)) return botGrantsResponse();
      if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/conversations\/[^/]+\/refused-turns$/.test(path))
        return NativeResponse.json({ refusedTurns: [], nextCursor: null });
      if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
        return new NativeResponse(null, { status: 204 });
      if (/\/people\/me\/approval-modes\/[^/]+$/.test(path))
        return NativeResponse.json({ asksEveryStep: false });
      return NativeResponse.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: () => undefined },
  );
});

const period = quietRunPeriod.ms;
const times = { ...askTimes };
beforeEach(() => {
  // Every time the page keeps while it watches a run, a hundred and fifty times faster.
  quietRunPeriod.ms = QUIET_RUN_MS / 150;
  askTimes.answerMs = LIVENESS_ANSWER_MS / 150;
  askTimes.retryMs = UNANSWERED_RETRY_MS / 150;
  askTimes.endingRetryMs = RUN_ENDING_RETRY_MS / 150;
  runs = [];
  stored = [];
  endings = new Map();
  lastRun = null;
  live = null;
  serverWork = [];
  conversationReads = 0;
  midTurn = new Map();
  sessionStorage.clear();
  queryClient.clear();
  queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            id: CHANNEL,
            name: "Notion",
            agentIds: [BOT],
            threadId: THREAD,
            active: true,
            lastMessageAt: "2026-12-11T00:04:47.000Z",
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: "2026-12-11T00:04:42.000Z",
            pinned: false,
            lastReadAt: null,
          } satisfies ChannelSummary,
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
});
afterEach(() => {
  quietRunPeriod.ms = period;
  Object.assign(askTimes, times);
  endLive();
  cleanup();
  forgetOpenedLines();
  resetHeldBusy();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The conversation as its route draws it: read from the server, then kept by the socket's words. */
function Conversation() {
  const read = useQuery(channelQueryOptions(CHANNEL));
  if (!read.data) return null;
  return <ChannelChat channel={read.data} runtimeAgentId={BOT} />;
}
function app() {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <Conversation />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

/** What the socket's handler does with the server's word that a turn began or ended. */
function socketSays(busy: boolean, work: ChannelWork[]) {
  const activity: ChannelActivityEvent = {
    channelId: CHANNEL,
    lastMessage: null,
    lastMessageAt: null,
    lastMessageAgentId: null,
    busy,
    work,
  };
  applyToRoster(queryClient, activity);
  queryClient.setQueryData<AgentChannel>(
    channelKeys.detail(CHANNEL),
    (channel) => applyChannelWork(channel, activity),
  );
}

/** Whether the conversation's row in the list says it is working. */
const rowWorking = () =>
  queryClient
    .getQueryData<InfiniteData<ChannelPage>>(channelKeys.list())
    ?.pages[0]?.channels.find((row) => row.id === CHANNEL)?.busy === true;

const busy = (view: ReturnType<typeof render>) =>
  view.getByRole("log").getAttribute("aria-busy");

/**
 * The conversation open on the Bot's ask for an app, the server carrying it on once the app is
 * ready, and "try now" typed while it works. Says how the run ends: `heard` when the socket's word
 * that the server let go of the turn reaches the page, `lost` when it never does.
 */
async function carriedOnWhileTyping(end: "heard" | "lost") {
  stored = [
    { id: "asked", role: "user", content: ASKED },
    { id: "connect", role: "assistant", content: CONNECT },
  ];
  lastRun = "asked-run";
  endings.set("asked-run", "succeeded");
  const view = render(app());
  await view.findByText(CONNECT, {}, { timeout: 15_000 });
  await waitFor(() => expect(busy(view)).toBe("false"), { timeout: 15_000 });

  // Notion is ready: the server carries the Bot on, and the socket says the turn is its work.
  serverWork = CARRYING;
  live = { runId: "carried", events: [], followers: new Set() };
  socketSays(true, CARRYING);
  await waitFor(() => expect(live?.followers.size ?? 0).toBeGreaterThan(0), {
    timeout: 15_000,
  });
  emit({ type: "RUN_STARTED", threadId: THREAD, runId: "carried" });
  for (const event of said("searching", SEARCHING)) emit(event);
  await waitFor(() => expect(busy(view)).toBe("true"), { timeout: 5_000 });

  // The person types while the Bot works: queued, and handed to the Bot for its next step.
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(view.getByRole("textbox", { name: "Message" }), STEER);
  await user.click(view.getByRole("button", { name: "Queue message" }));
  await waitFor(() => expect(midTurn.size).toBe(1), { timeout: 5_000 });

  // The Bot answers, its run ends, and the server lets go of the turn.
  for (const event of said("found", FOUND)) emit(event);
  stored = [
    ...stored,
    { id: "searching", role: "assistant", content: SEARCHING },
    { id: "found", role: "assistant", content: FOUND },
  ];
  endings.set("carried", "succeeded");
  emit({ type: "RUN_FINISHED", threadId: THREAD, runId: "carried" });
  endLive();
  serverWork = [];
  if (end === "heard") socketSays(false, []);
  return view;
}

/** The turn is over here: nothing working, the answer drawn, and "try now" sent as the next turn. */
async function settlesAndSendsWhatWasTyped(view: ReturnType<typeof render>) {
  // What was typed goes as the next turn, once the Bot is free.
  await waitFor(() => expect(runs).toHaveLength(1), { timeout: 20_000 });
  const sent = runs[0]?.messages.filter((message) => message.role === "user");
  expect(sent?.at(-1)?.content).toBe(STEER);
  expect(await view.findByText(STEERED, {}, { timeout: 10_000 })).toBeTruthy();
  // And the conversation is at rest, the carried turn's answer drawn.
  await waitFor(() => expect(busy(view)).toBe("false"), { timeout: 10_000 });
  // Drawn whole once its words have all arrived on screen.
  expect(await view.findByText(FOUND, {}, { timeout: 10_000 })).toBeTruthy();
  expect(
    view.queryByRole("button", { name: `Remove queued message: ${STEER}` }),
  ).toBeNull();
}

test("a turn the server carried on and ended settles here, and what was typed meanwhile goes next", async () => {
  const view = await carriedOnWhileTyping("heard");
  await settlesAndSendsWhatWasTyped(view);
  expect(rowWorking()).toBe(false);
}, 60_000);

test("a turn the server ended settles here though the socket's word of it never came, and what was typed meanwhile goes next", async () => {
  const view = await carriedOnWhileTyping("lost");
  await settlesAndSendsWhatWasTyped(view);
  // Read again from the server once it said no run was going, not taken on the socket's trust.
  expect(conversationReads).toBeGreaterThan(1);
  // And its row in the list no longer says it is working either.
  expect(rowWorking()).toBe(false);
}, 60_000);
