import { isPhoenixFrame } from "./phoenix-frame";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { ChannelChat } from "@/components/channels/channel-chat";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { forgetAgents } from "@/lib/copilot/kept-agents";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";

/*
 * A CONVERSATION RELOADED A MOMENT AFTER ITS BOT ANSWERED KEEPS THE ANSWER.
 *
 * Found by the stock AG-UI approval journey (backend e2e, `stock-agui-langgraph-langchain`), about two
 * runs in seven: a person allowed a Bot's change, the Bot answered with the order number, and the page
 * was reloaded at once. The answer showed for half a second and was gone, leaving the person's message
 * and the approved step, until the conversation was opened again.
 *
 * What happened, read from the page's own log in that journey: the conversation joined its thread
 * twice as it opened, as the app is drawn under StrictMode (main.tsx) and in development React runs
 * each effect twice on mount, and its agent is kept and ready at once (`useKeptAgent`). The first
 * join, given up for the second, was over at once and opened the gate every read of the store waits
 * on. The sidebar's list then arrived, its line for this conversation the Bot's answer, and its read
 * merged the whole stored history onto the agent before the second join had replayed anything. That
 * join's replay then rebuilt the agent from the thread's first run (the person's message and the step
 * waiting for approval) and was cut at its deadline before the second run, which carried the answer.
 * And the opening's own read after it had been taken over by the list's, so nothing read the store
 * again.
 *
 * The real provider, ChannelChat, its history reader and the AG-UI reducer, joining through a
 * stand-in for the Intelligence gateway's realtime protocol, as channel-join-replay does. The thread
 * is the journey's in shape: a first run that asks for the change and stops for approval, and a
 * second, after Allow once, that runs it and answers.
 */

type ChannelCache = InfiniteData<ChannelPage>;
type Frame = [string | null, string | null, string, string, unknown];
const NativeResponse = globalThis.Response;
const NativeWebSocket = globalThis.WebSocket;
const BOT = "reload-bot";
const THREAD = "reload-thread";
const channel: AgentChannel = {
  id: "reload-channel",
  name: "Seed order",
  agentIds: [BOT],
  threadId: THREAD,
  active: true,
  lastMessageAt: "2026-12-01T05:46:40.000Z",
};
const TOPIC = `thread:${THREAD}`;

const ASKED =
  "Place an order at the Fernhill Seed Shop for 2 packets of Moonglow tomato, then tell me the order number.";
const ANSWER =
  "I placed the order for 2 packets of Moonglow tomato. The order number is FS-61907.";
const TOOL = "mcp__fernhill-seed-shop__place_seed_order";
const ARGS = JSON.stringify({ variety: "Moonglow tomato", packets: 2 });
const RAN = "Ran: the app made this change. Do not make it again.";

const user = { id: "asked", role: "user", content: ASKED };
const step = {
  id: "step",
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id: "call-1",
      type: "function",
      function: { name: TOOL, arguments: ARGS },
    },
  ],
};
const granted = {
  id: `granted-tools:${BOT}`,
  role: "system",
  content: "You can use these apps for the person you are working with.",
};
const result = {
  id: "approval:request-1",
  role: "tool",
  toolCallId: "call-1",
  content: RAN,
};
const answer = { id: "answer", role: "assistant", content: ANSWER };

function event(run: string, seq: number, fields: Record<string, unknown>) {
  return {
    ...fields,
    threadId: THREAD,
    thread_id: THREAD,
    runId: run,
    run_id: run,
    metadata: { cpki_event_id: `${run}-${seq}`, cpki_event_seq: seq },
  };
}

/** The first run: the change asked for, and the run stopped for the person's approval. */
const FIRST_RUN = [
  event("run-1", 1, {
    type: "RUN_STARTED",
    input: { threadId: THREAD, runId: "run-1", messages: [user] },
  }),
  event("run-1", 2, {
    type: "TOOL_CALL_START",
    toolCallId: "call-1",
    toolCallName: TOOL,
    parentMessageId: "step",
  }),
  event("run-1", 3, {
    type: "TOOL_CALL_ARGS",
    toolCallId: "call-1",
    delta: ARGS,
  }),
  event("run-1", 4, { type: "TOOL_CALL_END", toolCallId: "call-1" }),
  event("run-1", 5, {
    type: "MESSAGES_SNAPSHOT",
    messages: [granted, user, step],
  }),
  event("run-1", 6, { type: "RUN_FINISHED" }),
];
/** The second run, after Allow once: the change made, and the Bot's answer. */
const SECOND_RUN = [
  event("run-2", 1, {
    type: "RUN_STARTED",
    input: { threadId: THREAD, runId: "run-2", messages: [granted, result] },
  }),
  event("run-2", 2, {
    type: "TEXT_MESSAGE_START",
    messageId: "answer",
    role: "assistant",
  }),
  event("run-2", 3, {
    type: "TEXT_MESSAGE_CONTENT",
    messageId: "answer",
    delta: ANSWER,
  }),
  event("run-2", 4, { type: "TEXT_MESSAGE_END", messageId: "answer" }),
  event("run-2", 5, {
    type: "MESSAGES_SNAPSHOT",
    messages: [granted, user, step, result, answer],
  }),
  event("run-2", 6, { type: "RUN_FINISHED" }),
];
/** The thread as the store holds it once the Bot has answered. */
const STORED = [user, step, granted, result, answer];

/** What the gateway does on the browser's nth join of the thread. */
let script: (
  send: (event: string, payload: unknown) => void,
  join: number,
) => Promise<void> = async () => {};
let joins = 0;
let gateway: ReturnType<typeof Bun.serve>;
let originalFetch: typeof fetch;

beforeAll(() => {
  gateway = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      return server.upgrade(request, { data: undefined })
        ? undefined
        : new NativeResponse("upgrade failed", { status: 400 });
    },
    websocket: {
      message(socket, message) {
        if (!isPhoenixFrame(message)) return;
        const [joinRef, ref, topic, name] = JSON.parse(
          String(message),
        ) as Frame;
        const send = (event: string, payload: unknown) => {
          if (socket.readyState === 1)
            socket.send(JSON.stringify([joinRef, null, TOPIC, event, payload]));
        };
        socket.send(
          JSON.stringify([
            joinRef,
            ref,
            topic,
            "phx_reply",
            { status: "ok", response: {} },
          ]),
        );
        if (name === "phx_join" && topic === TOPIC) {
          joins += 1;
          void script(send, joins);
        }
      },
    },
  });
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.WebSocket = NativeWebSocket;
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
      const bots = answerBotsList(url, init, { visible: [] });
      if (bots) return bots;
      if (url.pathname === botGrantsPath(BOT)) return botGrantsResponse();
      if (url.pathname === botPath(BOT))
        return NativeResponse.json({
          bot: { id: BOT, visibility: "public", canManage: true },
        });
      if (url.pathname === botComponentsPath(BOT))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      const approvals = approvalInboxResponse(url.pathname, {
        enabled: true,
        requests: [],
        rules: [],
        teamRules: [],
        questions: [],
      });
      if (approvals) return approvals;
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "intelligence",
          intelligence: { wsUrl: `ws://127.0.0.1:${gateway.port}/client` },
          telemetryDisabled: true,
        });
      if (/\/conversations\/[^/]+\/join-tokens$/.test(url.pathname))
        return NativeResponse.json(
          {
            joinToken: "join-token",
            expiresAt: new Date(Date.now() + 30_000).toISOString(),
            threadId: THREAD,
            runId: null,
            realtime: {
              clientUrl: `ws://127.0.0.1:${gateway.port}/client`,
              topic: TOPIC,
            },
          },
          { status: 201 },
        );
      if (url.pathname.endsWith(`/agent/${BOT}/connect`))
        return NativeResponse.json({
          threadId: THREAD,
          runId: null,
          joinToken: "join-token",
          realtime: {
            clientUrl: `ws://127.0.0.1:${gateway.port}/client`,
            topic: TOPIC,
          },
        });
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/(activity|signal-busy|mark-read)$/.test(
          url.pathname,
        )
      )
        return new NativeResponse(null, { status: 204 });
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/voice-sessions$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: STORED });
      throw new Error(`Unexpected fixture request: ${url.pathname}`);
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
afterEach(() => {
  cleanup();
  forgetAgents();
  queryClient.clear();
  joins = 0;
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
  gateway.stop(true);
});

const sleep = (milliseconds: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));

/** The roster, holding this conversation, with the Bot's answer as its latest line once `answered`. */
function roster(at: string, text: string) {
  const summary: ChannelSummary = {
    ...channel,
    summary: null,
    lastMessage: text,
    lastMessageAgentId: BOT,
    lastMessageAt: at,
    createdAt: "2026-12-01T05:45:00.000Z",
    pinned: false,
    lastReadAt: null,
  };
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [{ channels: [summary], nextCursor: null }],
    pageParams: [""],
  });
}

test("a conversation reloaded a moment after its Bot answered an approved change keeps the answer", async () => {
  script = async (send) => {
    // The join: the first run a moment later, and the second only after the join's deadline, as a
    // replay running slow does.
    await new Promise((resolve) => setTimeout(resolve, 400));
    for (const replayed of FIRST_RUN) send("ag_ui_event", replayed);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    for (const replayed of SECOND_RUN) send("ag_ui_event", replayed);
    send("replay_complete", { latestEventId: "run-2-6" });
    send("stream_idle", { latestEventId: "run-2-6" });
  };
  // As the app is drawn (main.tsx): in development React runs each effect twice as it mounts, so
  // the conversation joins its thread twice as it opens, the first join given up for the second.
  const view = render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
          <ChannelChat channel={channel} runtimeAgentId={BOT} />
        </CopilotKitProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
  // The sidebar's list of conversations arrives while the conversation's join is on its way, its
  // line for this one the Bot's answer, which reads the store.
  await sleep(150);
  await act(async () => roster("2026-12-01T05:46:50.000Z", ANSWER));

  // Past the second join's deadline, and the reads after it: the answer is on screen, and stays.
  await sleep(4_000);
  await waitFor(
    () => expect(view.container.textContent ?? "").toContain("FS-61907"),
    {
      timeout: 4_000,
    },
  );
  await sleep(2_000);
  expect(view.container.textContent ?? "").toContain("FS-61907");
}, 30_000);
