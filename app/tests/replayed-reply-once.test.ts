import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  CopilotKitCore,
  CopilotKitCoreRuntimeConnectionStatus,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mergeStoredMessages } from "@/components/channels/channel-chat";
import { forgetAgents, joinKept, keptAgent } from "@/lib/copilot/kept-agents";

/**
 * A Bot's reply comes out once, however the page came to hold it before a join replays it.
 *
 * FOUND IN THE TWO-SERVER KILL TEST, IN WEBKIT (carry-on-server-killed-step): the server running a
 * turn was killed mid-step and another server carried the turn to its answer. The page read the
 * stored thread, which held that answer whole, and then joined the thread, which replayed the run
 * that wrote it from its first event. The answer was drawn twice in one bubble ("…gave 1.Slow-step
 * report …: gave 1."), and stayed that way.
 *
 * The real SDK core and a conversation's kept agent, joining through the runtime's own `/connect`
 * over HTTP, as the app does. Only the runtime is a stand-in: it sends what the gateway replays, in
 * the AG-UI events the gateway sends them in. The store's copy is put on the agent the way the
 * conversation merges a read of the thread (`mergeStoredMessages`).
 */

const THREAD = "replay-thread";
const BOT = "replay-bot";
const ASKED: Message = { id: "asked", role: "user", content: "Run the step." };
const ANSWER = "Slow-step report: the command gave 1.";
const FIRST = "Slow-step report: ";
const REST = "the command gave 1.";

/** Bun's own, which its server answers with: happy-dom puts its own in the global scope. */
const NativeResponse = globalThis.Response;
let server: ReturnType<typeof Bun.serve>;
/** What the next join replays. */
let replay: unknown[] = [];

const started = (runId: string) => ({
  type: "RUN_STARTED",
  threadId: THREAD,
  runId,
});
const finished = (runId: string) => ({
  type: "RUN_FINISHED",
  threadId: THREAD,
  runId,
});

beforeAll(() => {
  GlobalRegistrator.register();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (path.endsWith("/connect"))
        return new NativeResponse(
          replay.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      return new NativeResponse("not here", { status: 404 });
    },
  });
});
afterAll(() => {
  server.stop(true);
  GlobalRegistrator.unregister();
});
afterEach(() => {
  forgetAgents();
  replay = [];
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
  const agent = keptAgent(
    copilotkit,
    { person: "sam", organization: "default", runtimeAgentId: BOT, threadId },
    `channel:${threadId}`,
  );
  const join = () => joinKept(copilotkit, agent);
  /** The stored thread, merged onto what the agent holds, as a read of it is. */
  const read = (stored: Message[]) =>
    agent.setMessages(mergeStoredMessages(agent.messages, stored));
  const said = () =>
    agent.messages
      .filter((message) => message.role === "assistant")
      .map((message) => message.content);
  return { agent, join, read, said };
}

test("a reply the stored thread held whole, then replayed from its start by a join, comes out once", async () => {
  const { agent, join, read, said } = await conversation("whole-then-replay");
  agent.setMessages([ASKED]);
  // The read that came first: the carried run's answer, whole.
  read([ASKED, { id: "answer", role: "assistant", content: ANSWER }]);
  expect(said()).toEqual([ANSWER]);

  // The join: the run that carried the turn on, from its first event.
  replay = [
    started("carried-on"),
    { type: "TEXT_MESSAGE_START", messageId: "answer", role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "answer", delta: FIRST },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "answer", delta: REST },
    { type: "TEXT_MESSAGE_END", messageId: "answer" },
    finished("carried-on"),
  ];
  await join();

  expect(said()).toEqual([ANSWER]);
});

test("a reply heard in part, then read whole, then resumed by a join from where it was heard, comes out once", async () => {
  const { agent, join, read, said } = await conversation("part-read-resume");
  agent.setMessages([ASKED]);
  // Heard live up to here, then the connection went.
  replay = [
    started("going"),
    { type: "TEXT_MESSAGE_START", messageId: "answer", role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "answer", delta: FIRST },
  ];
  await join();
  expect(said()).toEqual([FIRST]);

  // The store, read meanwhile, has all of it.
  read([ASKED, { id: "answer", role: "assistant", content: ANSWER }]);
  expect(said()).toEqual([ANSWER]);

  // Joined again: the gateway sends what came after the last event heard.
  replay = [
    { type: "TEXT_MESSAGE_CONTENT", messageId: "answer", delta: REST },
    { type: "TEXT_MESSAGE_END", messageId: "answer" },
    finished("going"),
  ];
  await join();

  expect(said()).toEqual([ANSWER]);
});

test("a reply heard live that goes on under the same id after a step keeps every part", async () => {
  const { agent, join, said } = await conversation("live-same-id");
  agent.setMessages([ASKED]);
  replay = [
    started("live"),
    { type: "TEXT_MESSAGE_START", messageId: "answer", role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "answer", delta: FIRST },
    { type: "TEXT_MESSAGE_END", messageId: "answer" },
    { type: "TEXT_MESSAGE_START", messageId: "answer", role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "answer", delta: REST },
    { type: "TEXT_MESSAGE_END", messageId: "answer" },
    finished("live"),
  ];
  await join();

  expect(said()).toEqual([ANSWER]);
});

test("reasoning held whole, then replayed from its start, comes out once", async () => {
  const { agent, join, read } = await conversation("reasoning-replay");
  agent.setMessages([ASKED]);
  const thought = "Run the step, then report it.";
  read([ASKED, { id: "thought", role: "reasoning", content: thought }]);

  replay = [
    started("carried-on"),
    { type: "REASONING_START", messageId: "thinking" },
    {
      type: "REASONING_MESSAGE_START",
      messageId: "thought",
      role: "reasoning",
    },
    { type: "REASONING_MESSAGE_CONTENT", messageId: "thought", delta: thought },
    { type: "REASONING_MESSAGE_END", messageId: "thought" },
    { type: "REASONING_END", messageId: "thinking" },
    finished("carried-on"),
  ];
  await join();

  expect(
    agent.messages
      .filter((message) => message.role === "reasoning")
      .map((message) => message.content),
  ).toEqual([thought]);
});
