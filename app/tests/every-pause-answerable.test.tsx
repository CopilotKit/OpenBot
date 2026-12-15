import { isPhoenixFrame } from "./phoenix-frame";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider, useCopilotKit } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { MotionGlobalConfig } from "motion/react";
import { ChannelChat } from "@/components/channels/channel-chat";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { forgetAgents } from "@/lib/copilot/kept-agents";
import { RunPausedTool } from "@/lib/copilot/run-paused-tool";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";

/*
 * EVERY PAUSE IN A CONVERSATION CAN BE ANSWERED, FOR EVERY BOT. A routine nobody watches pauses at its
 * step limit with OpenBot's own call (`openbot_run_paused`), and the conversation draws the call as its
 * card, answerable once the SDK hands the call to the card (the human-in-the-loop restore on joining).
 *
 * FOUND IN THE END-TO-END TEST (2026-12-12, a stock openai-agents Bot, Chrome and Safari): the routine
 * fired twice in one conversation. The first pause was answered, Keep going carried the work on; the
 * second pause sat on "Checking how far it got…" for good, never answerable, though the thread held the
 * call whole. A built-in Bot passed the same journey. A stock AG-UI Bot hands back its conversation in
 * a `MESSAGES_SNAPSHOT` after every step, as most do, and the built-in Bot never does.
 *
 * The real provider, ChannelChat, the card's tool and the AG-UI reducer, joining through the
 * Intelligence gateway's realtime protocol as OpenBot does. The gateway and the HTTP edge are the
 * stand-ins; what the gateway replays is the thread of the journey's two firings, its shapes as the
 * captured run's (ids, the steps' snapshots, the pause's events, each run's outcome), with fewer
 * steps.
 */

type ChannelCache = InfiniteData<ChannelPage>;
type Frame = [string | null, string | null, string, string, unknown];
type Event = Record<string, unknown>;
type Message = Record<string, unknown>;
const NativeResponse = globalThis.Response;
const NativeWebSocket = globalThis.WebSocket;
const channel: AgentChannel = {
  id: "pause-twice-channel",
  name: "Stockroom",
  agentIds: ["stock-bot"],
  threadId: "pause-twice-thread",
  active: true,
  lastMessageAt: "2026-12-12T06:48:44.000Z",
};
const TOPIC = `thread:${channel.threadId}`;
const STEPS = 3;
const PAUSE_ARGS = JSON.stringify({
  reason: "step_limit",
  verdict: "progressing",
  summary: "It was working through the job one step at a time.",
  steps: STEPS,
});

let originalFetch: typeof fetch;
let gateway: ReturnType<typeof Bun.serve>;
let replay: Event[] = [];
/** How long the gateway's replay takes past its last event: past the join's deadline, or not. */
let replayTakesMs = 0;
let stored: Message[] = [];
/** The runs the page started: the person's answers, carried on. */
const answers: { runId: string; messages: Message[] }[] = [];
let core: ReturnType<typeof useCopilotKit>["copilotkit"] | undefined;

function CoreProbe() {
  core = useCopilotKit().copilotkit;
  return null;
}

/**
 * One thread's events, as the gateway hands them on: one firing of the routine, its steps, OpenBot's
 * pause, and the answer's run. `snapshots`: the Bot hands back its conversation after every step, as
 * a stock AG-UI Bot does (the server puts OpenBot's pauses back in it, `withPausesKept`).
 */
function thread({ snapshots }: { snapshots: boolean }) {
  const events: Event[] = [];
  const conversation: Message[] = [
    { id: "standing-role:stock-bot", role: "system", content: "You count." },
  ];
  let seq = 0;
  let run = "";
  const emit = (fields: Event) => {
    seq += 1;
    events.push({
      ...fields,
      threadId: channel.threadId,
      runId: run,
      metadata: { cpki_event_id: `${run}:${seq}`, cpki_event_seq: seq },
    });
  };
  const start = (runId: string, input: Message[] = []) => {
    run = runId;
    seq = 0;
    emit({
      type: "RUN_STARTED",
      input: { runId, threadId: channel.threadId, messages: input },
    });
  };
  const steps = (firing: string, from: number) => {
    for (let step = from; step < from + STEPS; step += 1) {
      const call = `call_${firing}_${step}`;
      const message = `msg_${firing}_${step}`;
      const args = JSON.stringify({ command: `count shelf ${step}` });
      emit({ type: "STEP_STARTED", stepName: "assistant" });
      emit({
        type: "TOOL_CALL_START",
        toolCallId: call,
        toolCallName: "computer_run_command",
        parentMessageId: message,
      });
      emit({ type: "TOOL_CALL_ARGS", toolCallId: call, delta: args });
      emit({ type: "TOOL_CALL_END", toolCallId: call });
      emit({ type: "STEP_FINISHED", stepName: "assistant" });
      conversation.push({
        id: message,
        role: "assistant",
        toolCalls: [
          {
            id: call,
            type: "function",
            function: { name: "computer_run_command", arguments: args },
          },
        ],
      });
      if (snapshots)
        emit({ type: "MESSAGES_SNAPSHOT", messages: [...conversation] });
      const result = {
        id: `result_${firing}_${step}`,
        role: "tool",
        toolCallId: call,
        content: JSON.stringify({ exitCode: 0, stdout: `shelf ${step}` }),
      };
      emit({
        type: "TOOL_CALL_RESULT",
        messageId: result.id,
        role: "tool",
        toolCallId: call,
        content: result.content,
      });
      conversation.push(result);
    }
  };
  const firing = (name: string) => {
    start(`run-${name}`);
    emit({
      type: "ACTIVITY_SNAPSHOT",
      messageId: `turn-origin:openbot-instruction:routine-run:${name}`,
      activityType: "openbot-turn-origin",
      content: { kind: "routine", instruction: "Count every shelf." },
      replace: true,
    });
    steps(name, 0);
    const pause = `openbot-pause-${name}`;
    emit({
      type: "TOOL_CALL_START",
      toolCallId: pause,
      toolCallName: "openbot_run_paused",
      parentMessageId: pause,
    });
    emit({ type: "TOOL_CALL_ARGS", toolCallId: pause, delta: PAUSE_ARGS });
    emit({ type: "TOOL_CALL_END", toolCallId: pause });
    emit({
      type: "RUN_FINISHED",
      outcome: { type: "success", pendingToolCallIds: [pause] },
    });
    conversation.push({
      id: pause,
      role: "assistant",
      toolCalls: [
        {
          id: pause,
          type: "function",
          function: { name: "openbot_run_paused", arguments: PAUSE_ARGS },
        },
      ],
    });
    return pause;
  };

  const first = firing("first");
  // The person's Keep going: the answer is the first message of the run it starts.
  const answer = {
    id: "answer-first",
    role: "tool",
    toolCallId: first,
    content: JSON.stringify({ choice: "keep_going" }),
  };
  start("run-keep-going", [answer]);
  conversation.push(answer);
  steps("kept", STEPS);
  const done = "msg-done";
  emit({ type: "TEXT_MESSAGE_START", messageId: done, role: "assistant" });
  emit({
    type: "TEXT_MESSAGE_CONTENT",
    messageId: done,
    delta: "All shelves counted.",
  });
  emit({ type: "TEXT_MESSAGE_END", messageId: done });
  conversation.push({
    id: done,
    role: "assistant",
    content: "All shelves counted.",
  });
  if (snapshots)
    emit({ type: "MESSAGES_SNAPSHOT", messages: [...conversation] });
  emit({ type: "RUN_FINISHED", outcome: { type: "success" } });

  const second = firing("second");
  return {
    events,
    first,
    second,
    stored: conversation.filter((message) => message.role !== "system"),
  };
}

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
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
        const [joinRef, ref, topic, event, payload] = JSON.parse(
          String(message),
        ) as Frame;
        socket.send(
          JSON.stringify([
            joinRef,
            ref,
            topic,
            "phx_reply",
            { status: "ok", response: {} },
          ]),
        );
        if (event !== "phx_join" || topic !== TOPIC) return;
        const send = (name: string, payload: unknown) =>
          socket.send(JSON.stringify([joinRef, null, TOPIC, name, payload]));
        const params = (payload ?? {}) as { stream_mode?: string };
        if (params.stream_mode === "run") {
          // The answer's run: the Bot carries on, and is done.
          const runId = answers.at(-1)?.runId ?? "run-answer";
          const at = (type: string, seq: number) => ({
            type,
            threadId: channel.threadId,
            runId,
            metadata: { cpki_event_id: `${runId}:${seq}`, cpki_event_seq: seq },
          });
          send("ag_ui_event", at("RUN_STARTED", 1));
          send("ag_ui_event", at("RUN_FINISHED", 2));
          return;
        }
        void (async () => {
          for (const each of replay) send("ag_ui_event", each);
          if (replayTakesMs > 0)
            await new Promise((resolve) => setTimeout(resolve, replayTakesMs));
          const last = replay.at(-1)?.metadata as { cpki_event_id: string };
          if (socket.readyState !== 1) return;
          send("replay_complete", { latestEventId: last.cpki_event_id });
          send("stream_idle", { latestEventId: last.cpki_event_id });
        })();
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
      if (url.pathname === botGrantsPath("stock-bot"))
        return botGrantsResponse();
      if (url.pathname === botPath("stock-bot"))
        return NativeResponse.json({
          bot: { id: "stock-bot", visibility: "public", canManage: true },
        });
      if (url.pathname === botComponentsPath("stock-bot"))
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
          agents: { "stock-bot": { description: "Fixture", capabilities: {} } },
          mode: "intelligence",
          intelligence: { wsUrl: `ws://127.0.0.1:${gateway.port}/client` },
          telemetryDisabled: true,
        });
      const realtime = {
        clientUrl: `ws://127.0.0.1:${gateway.port}/client`,
        topic: TOPIC,
      };
      if (/\/conversations\/[^/]+\/join-tokens$/.test(url.pathname))
        return NativeResponse.json(
          {
            joinToken: "join-token",
            expiresAt: new Date(Date.now() + 30_000).toISOString(),
            threadId: channel.threadId,
            runId: null,
            realtime,
          },
          { status: 201 },
        );
      if (url.pathname.endsWith("/agent/stock-bot/run")) {
        const body = JSON.parse(String(init?.body)) as {
          runId: string;
          messages: Message[];
        };
        answers.push(body);
        return NativeResponse.json({
          threadId: channel.threadId,
          runId: body.runId,
          joinToken: "join-token",
          realtime,
        });
      }
      if (url.pathname.endsWith("/agent/stock-bot/connect"))
        return NativeResponse.json({
          threadId: channel.threadId,
          runId: null,
          joinToken: "join-token",
          realtime,
        });
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/(activity|signal-busy)$/.test(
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
        return NativeResponse.json({ messages: stored });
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
});
afterAll(() => {
  MotionGlobalConfig.skipAnimations = false;
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
  gateway.stop(true);
});

function roster() {
  const summary: ChannelSummary = {
    ...channel,
    summary: null,
    lastMessage: "Keep going?",
    lastMessageAgentId: "stock-bot",
    lastMessageAt: channel.lastMessageAt,
    createdAt: "2026-12-12T06:40:00.000Z",
    pinned: false,
    lastReadAt: null,
  };
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [{ channels: [summary], nextCursor: null }],
    pageParams: [""],
  });
}

/** The cards drawn for each pause, by its call: answered, answerable, or still arriving. */
function cards(container: HTMLElement) {
  return [...container.querySelectorAll("[data-message-id^=openbot-pause-]")]
    .map((item) => {
      const card = item.querySelector("[data-slot=run-paused-card]");
      const state = !card
        ? "arriving"
        : card.getAttribute("data-answered")
          ? `answered:${card.getAttribute("data-answered")}`
          : card.querySelector("input[type=radio]:not([disabled])")
            ? "answerable"
            : "waiting";
      return [item.getAttribute("data-message-id"), state] as const;
    })
    .filter(([id]) => id !== null);
}

const BOTS = [
  {
    snapshots: false,
    bot: "a built-in Bot, which never hands back its conversation",
  },
  {
    snapshots: true,
    bot: "a stock AG-UI Bot, which hands back its conversation every step",
  },
];
const JOINS = [
  { takesMs: 0, join: "replayed within the join's deadline" },
  /*
   * The journey's case: the stock Bot's thread, two firings of a hundred steps with a snapshot each,
   * was 38 MB to replay, past the join's deadline (`JOIN_DEADLINE_MS`), so the join was ended there
   * and the stored history took its place, with no call handed to its card.
   */
  { takesMs: 2500, join: "replayed past the join's deadline" },
];

for (const { snapshots, bot } of BOTS)
  for (const { takesMs, join } of JOINS)
    test(`the second pause in a conversation can be answered as the first was: ${bot}, ${join}`, async () => {
      const made = thread({ snapshots });
      replay = made.events;
      replayTakesMs = takesMs;
      stored = made.stored;
      roster();

      const view = render(
        <QueryClientProvider client={queryClient}>
          <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
            <CoreProbe />
            <RunPausedTool />
            <ChannelChat channel={channel} runtimeAgentId="stock-bot" />
          </CopilotKitProvider>
        </QueryClientProvider>,
      );

      await waitFor(
        () =>
          expect(cards(view.container)).toEqual([
            [made.first, "answered:keep_going"],
            [made.second, "answerable"],
          ]),
        { timeout: 6000 },
      );

      // And the answer is carried out: Keep going goes back as the call's result, in the next run.
      answers.length = 0;
      const card = view.container.querySelector(
        `[data-message-id="${made.second}"] [data-slot=run-paused-card]`,
      );
      const keepGoing = card?.querySelector<HTMLInputElement>(
        "input[type=radio][value=keep_going]",
      );
      expect(keepGoing).toBeTruthy();
      await act(async () => keepGoing?.click());
      const buttons = [
        ...(card?.querySelectorAll<HTMLButtonElement>(
          "button:not([disabled])",
        ) ?? []),
      ];
      await act(async () => buttons.at(-1)?.click());
      await waitFor(
        () =>
          expect(
            answers.flatMap((run) =>
              run.messages
                .filter(
                  (message) =>
                    message.role === "tool" &&
                    message.toolCallId === made.second,
                )
                .map((message) => JSON.parse(String(message.content))),
            ),
          ).toEqual([{ choice: "keep_going" }]),
        { timeout: 4000 },
      );
      expect(
        core?.getAgent(`channel:${channel.id}`)?.messages.map((m) => m.id),
      ).toContain(made.second);
    }, 20_000);
