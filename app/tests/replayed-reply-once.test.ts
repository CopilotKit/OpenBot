import { isPhoenixFrame } from "./phoenix-frame";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  CopilotKitCore,
  CopilotKitCoreRuntimeConnectionStatus,
} from "@copilotkit/react-core/v2";
import { mergeStoredMessages } from "@/components/channels/channel-chat";
import { forgetAgents, joinKept, keptAgent } from "@/lib/copilot/kept-agents";

/**
 * A Bot's reply comes out once, however the page came to hold it before a join replays it.
 *
 * FOUND IN THE TWO-SERVER KILL TEST, IN WEBKIT: the server running a turn was killed mid-step and
 * another server carried the turn to its answer. The page, which had heard the turn up to the step,
 * read the stored thread, which held that answer whole, and then joined the thread again, which sent
 * everything after the last event the page had heard: the run that wrote the answer, from its first
 * event. The answer was drawn twice in one bubble ("…gave 1.Slow-step report …: gave 1.").
 *
 * The real SDK core and a conversation's kept agent, joining as the app does on Intelligence: a REST
 * `/connect` for the join token, then the gateway's Phoenix channel, which sends a thread's events
 * after the `last_seen_event_id` the join names, then `replay_complete`, and `stream_idle` once no run
 * is going. Only the runtime and that gateway are stand-ins. The store's copy is put on the agent the
 * way the conversation merges a read of the thread (`mergeStoredMessages`).
 */

const BOT = "replay-bot";
const ASKED: Message = { id: "asked", role: "user", content: "Run the step." };
const ANSWER = "Slow-step report: the command gave 1.";
const FIRST = "Slow-step report: ";
const REST = "the command gave 1.";

type Frame = [string | null, string | null, string, string, unknown];

/** Every thread's events, in order, as the gateway keeps them. */
const threads = new Map<string, Record<string, unknown>[]>();
/** Whether a thread has a run going, so a join stays open for more of it. */
const going = new Set<string>();

let server: ReturnType<typeof Bun.serve<{ threadId?: string }>>;

/** A run's events as the gateway stamps them: its run, and each event's id and place in the run. */
function record(threadId: string, runId: string, events: object[]) {
  const log = threads.get(threadId) ?? [];
  for (const event of events) {
    const seq = log.filter((logged) => logged.run_id === runId).length + 1;
    log.push({
      ...event,
      threadId,
      runId,
      thread_id: threadId,
      run_id: runId,
      metadata: {
        cpki_event_id: `${threadId}-${log.length + 1}`,
        cpki_event_seq: seq,
      },
    });
  }
  threads.set(threadId, log);
}

/**
 * The SDK's core reaches the runtime only in a browser (`typeof window`). Bun's own globals stand in
 * for the page's: its fetch, WebSocket, streams and abort signals are the platform's, where a DOM
 * library's would add a page's cross-origin rules this test has no page for.
 */
const page = globalThis as { window?: unknown };
const hadWindow = "window" in page;

beforeAll(() => {
  if (!hadWindow) page.window = globalThis;
  server = Bun.serve<{ threadId?: string }>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, bun) {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/client"))
        return bun.upgrade(request, { data: {} })
          ? undefined
          : new Response("upgrade failed", { status: 400 });
      const clientUrl = `ws://127.0.0.1:${bun.port}/client`;
      if (url.pathname.endsWith("/info"))
        return Response.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "intelligence",
          intelligence: { wsUrl: clientUrl },
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith(`/agent/${BOT}/connect`))
        return request.json().then((body) => {
          const threadId = (body as { threadId: string }).threadId;
          return Response.json({
            threadId,
            runId: null,
            joinToken: "join-token",
            realtime: { clientUrl, topic: `thread:${threadId}` },
          });
        });
      return new Response("not here", { status: 404 });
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
        if (event !== "phx_join" || !topic.startsWith("thread:")) return;
        const threadId = topic.slice("thread:".length);
        const send = (name: string, body: unknown) =>
          socket.send(JSON.stringify([joinRef, null, topic, name, body]));
        const log = threads.get(threadId) ?? [];
        const after = (payload as { last_seen_event_id?: string } | null)
          ?.last_seen_event_id;
        const from = after
          ? log.findIndex(
              (logged) =>
                (logged.metadata as { cpki_event_id: string }).cpki_event_id ===
                after,
            ) + 1
          : 0;
        for (const logged of log.slice(from)) send("ag_ui_event", logged);
        const latestEventId =
          (log.at(-1)?.metadata as { cpki_event_id?: string } | undefined)
            ?.cpki_event_id ?? null;
        send("replay_complete", { latestEventId });
        if (!going.has(threadId)) send("stream_idle", { latestEventId });
      },
    },
  });
});
afterAll(() => {
  server.stop(true);
  if (!hadWindow) delete page.window;
});
afterEach(() => {
  forgetAgents();
  threads.clear();
  going.clear();
});

/** A conversation's kept agent on a core that has heard from the runtime. */
async function conversation(threadId: string) {
  const copilotkit = new CopilotKitCore({
    runtimeUrl: `http://127.0.0.1:${server.port}/api/copilotkit`,
  });
  for (let tries = 0; tries < 200; tries += 1) {
    if (
      copilotkit.runtimeConnectionStatus ===
      CopilotKitCoreRuntimeConnectionStatus.Connected
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(copilotkit.runtimeConnectionStatus).toBe(
    CopilotKitCoreRuntimeConnectionStatus.Connected,
  );
  const agent = keptAgent(
    copilotkit,
    { person: "sam", organization: "default", runtimeAgentId: BOT, threadId },
    `channel:${threadId}`,
  );
  /** Joined until the gateway says no run is going, or for a moment when one is. */
  const join = async () => {
    const joined = joinKept(copilotkit, agent);
    if (!going.has(threadId)) return joined;
    await new Promise((resolve) => setTimeout(resolve, 200));
    // The connection drops: the run goes on without this page.
    await agent.detachActiveRun();
    await joined.catch(() => undefined);
  };
  /** The stored thread, merged onto what the agent holds, as a read of it is. */
  const read = (stored: Message[]) =>
    agent.setMessages(mergeStoredMessages(agent.messages, stored));
  const said = (role = "assistant") =>
    agent.messages
      .filter((message) => message.role === role)
      .map((message) => message.content)
      // A message that holds only a step has no words of its own.
      .filter((content) => typeof content === "string" && content !== "");
  return { agent, join, read, said };
}

/** The person's turn, cut off with the Bot mid-step. */
function cutOff(threadId: string) {
  record(threadId, "cut-off", [
    { type: "RUN_STARTED" },
    {
      type: "TOOL_CALL_START",
      toolCallId: "step",
      toolCallName: "computer_run_command",
    },
    { type: "TOOL_CALL_ARGS", toolCallId: "step", delta: "{}" },
    { type: "TOOL_CALL_END", toolCallId: "step" },
    { type: "RUN_FINISHED" },
  ]);
}

const said = (messageId: string, ...deltas: string[]) => [
  { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
  ...deltas.map((delta) => ({
    type: "TEXT_MESSAGE_CONTENT",
    messageId,
    delta,
  })),
  { type: "TEXT_MESSAGE_END", messageId },
];

test("a reply the stored thread held whole, then replayed from its start by a join, comes out once", async () => {
  const thread = "whole-then-replay";
  const page = await conversation(thread);
  page.agent.setMessages([ASKED]);
  cutOff(thread);
  await page.join();

  // Another server carries the turn on to its answer.
  record(thread, "carried-on", [
    { type: "RUN_STARTED" },
    ...said("answer", FIRST, REST),
    { type: "RUN_FINISHED" },
  ]);
  // The page reads the stored thread first, which holds that answer whole...
  page.read([
    ASKED,
    ...page.agent.messages.filter((message) => message.id !== ASKED.id),
    { id: "answer", role: "assistant", content: ANSWER },
  ]);
  expect(page.said()).toContain(ANSWER);

  // ...and then joins again, and is sent the run that carried the turn on.
  await page.join();

  expect(page.said()).toEqual([ANSWER]);
});

test("a reply heard in part, then read whole, then resumed by a join from where it was heard, comes out once", async () => {
  const thread = "part-read-resume";
  const page = await conversation(thread);
  page.agent.setMessages([ASKED]);
  going.add(thread);
  record(thread, "going", [
    { type: "RUN_STARTED" },
    { type: "TEXT_MESSAGE_START", messageId: "answer", role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "answer", delta: FIRST },
  ]);
  // Heard live up to here, and then the connection drops.
  await page.join();
  expect(page.said()).toEqual([FIRST]);

  // The rest of the reply, and the run's end, while the page was away.
  going.delete(thread);
  record(thread, "going", [
    { type: "TEXT_MESSAGE_CONTENT", messageId: "answer", delta: REST },
    { type: "TEXT_MESSAGE_END", messageId: "answer" },
    { type: "RUN_FINISHED" },
  ]);
  // The store, read meanwhile, has all of it.
  page.read([ASKED, { id: "answer", role: "assistant", content: ANSWER }]);
  expect(page.said()).toEqual([ANSWER]);

  // Joined again: the gateway sends what came after the last event heard.
  await page.join();

  expect(page.said()).toEqual([ANSWER]);
});

test("a reply heard live that goes on under the same id after a step keeps every part", async () => {
  const thread = "live-same-id";
  const page = await conversation(thread);
  page.agent.setMessages([ASKED]);
  record(thread, "live", [
    { type: "RUN_STARTED" },
    ...said("answer", FIRST),
    ...said("answer", REST),
    { type: "RUN_FINISHED" },
  ]);
  await page.join();

  expect(page.said()).toEqual([ANSWER]);
});

test("reasoning the stored thread held whole, then replayed from its start by a join, comes out once", async () => {
  const thread = "reasoning-replay";
  const page = await conversation(thread);
  page.agent.setMessages([ASKED]);
  cutOff(thread);
  await page.join();
  const thought = "Run the step, then report it.";
  record(thread, "carried-on", [
    { type: "RUN_STARTED" },
    { type: "REASONING_START", messageId: "thinking" },
    {
      type: "REASONING_MESSAGE_START",
      messageId: "thought",
      role: "reasoning",
    },
    { type: "REASONING_MESSAGE_CONTENT", messageId: "thought", delta: thought },
    { type: "REASONING_MESSAGE_END", messageId: "thought" },
    { type: "REASONING_END", messageId: "thinking" },
    ...said("answer", ANSWER),
    { type: "RUN_FINISHED" },
  ]);
  page.agent.setMessages([
    ...page.agent.messages,
    { id: "thought", role: "reasoning", content: thought },
  ] as Message[]);

  await page.join();

  expect(page.said("reasoning")).toEqual([thought]);
});
