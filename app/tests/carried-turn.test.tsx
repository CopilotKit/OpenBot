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
import { CopilotKitProvider, useFrontendTool } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { z } from "zod";
import { ChannelChat } from "@/components/channels/channel-chat";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import {
  askTimes,
  LIVENESS_ANSWER_MS,
  QUIET_RUN_MS,
  quietRunPeriod,
  RUN_ENDED_UNHEARD,
  RUN_ENDING_RETRY_MS,
  RUN_UNREACHABLE,
  UNANSWERED_RETRY_MS,
} from "@/lib/copilot/quiet-run";
import { TURN_CUT_OFF } from "@/lib/copilot/stopped-turn";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import { openEveryFold } from "./open-folds";
import { settleReactWork } from "./settle-react-work";

/**
 * A turn the server carries on by itself, followed by the page.
 *
 * The server runs a Bot's computer steps in the run and answers them there, so the page only draws
 * them, and it carries a person's turn on in a run of its own: past one run's step limit or deadline,
 * or on another server after the one running it stopped. Before the page followed such a turn, a page
 * that heard its own run end showed the steps up to there and no answer, with nothing working, and a
 * page that slept through the run that stopped woke to "The Bot stopped before it finished" under a
 * turn the server had carried to its answer.
 *
 * End to end in the app: the real conversation and the CopilotKit core, against a runtime that
 * answers as the real one does. A run streams its events; a join while a run is live sends the thread
 * so far and that run's events as they come, until it ends; a join with nothing live replays the
 * thread's last run. The server keeps each run's ending, and says which run is going.
 */

const BOT = "carried-bot";
const channel: AgentChannel = {
  id: "carried-channel",
  name: "Report",
  agentIds: [BOT],
  threadId: "carried-thread",
  active: true,
  lastMessageAt: "2026-11-26T00:00:00.000Z",
};
const NativeResponse = globalThis.Response;
const encoder = new TextEncoder();

const ASKED =
  "Write the numbers to a file, add them up, and tell me the total.";
const ABOUT_TO = "I'll save the numbers and add them up on my computer.";
const SAVED = "numbers.txt";
const COMMAND = "paste -sd+ numbers.txt | bc";
const PRINTED = "1234";
const DONE = "The total is 1234.";

let runs: RunAgentInput[] = [];
/** The thread as the server has stored it. */
let stored: Message[] = [];
/** How each run ended, as the server keeps it. */
let endings = new Map<string, "succeeded" | "failed">();
/** The thread's last run, which a join with nothing live replays. */
let lastRun: string | null = null;
/** The run live on the thread: its events so far, and the joins following it. */
let live: {
  runId: string;
  events: unknown[];
  followers: Set<ReadableStreamDefaultController<Uint8Array>>;
} | null = null;
/** How the next run the page asks for goes. */
let onRun: (input: RunAgentInput) => Response = () => {
  throw new Error("A run nobody planned for");
};
/** Each time this page ran a computer step itself. Never, when the server runs them. */
let stepsRunHere = 0;
/** The stops the runtime was asked for, by address. */
let stops: string[] = [];
/** Whether the server refuses a Stop, as it does for a turn that is not the asker's. */
let stopRefused = false;
/**
 * How long the server takes, now, to answer the page's asks about the conversation's run (a join
 * token, a run's ending). Nothing, unless a test says.
 */
let slowAnswers: () => number = () => 0;
/** Whether the server refuses a join token now, its live channels unavailable. */
let joinsRefused: () => boolean = () => false;
/** Whether a join token for a thread nothing has run in is refused, as the server refuses it (409). */
let notStartedWhileEmpty = false;
/** The steps the person was asked about, as the server's inbox lists them. None, unless a test says. */
let asked: unknown[] = [];
let originalFetch: typeof fetch;

/**
 * An answer that takes `ms`, as a slow server's does, given up as a real fetch is when aborted. The
 * server's time is the server's own (a plain pause it takes whatever the page does); the page's
 * fetch, as a real one, settles on the answer or on its own abort, whichever comes. No assertion
 * reads this time: it is how slow the stand-in server is, at the scale the test plays it.
 */
async function after(ms: number, signal: AbortSignal | null | undefined) {
  if (ms <= 0) return;
  await abortable(Bun.sleep(ms), signal);
}

/** `answer`, unless `signal` aborts first, which rejects as a real fetch does. */
function abortable<T>(
  answer: Promise<T>,
  signal: AbortSignal | null | undefined,
): Promise<T> {
  if (!signal) return answer;
  return new Promise<T>((resolve, reject) => {
    const abort = () =>
      reject(new DOMException("The operation was aborted.", "AbortError"));
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    answer
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

const frame = (event: unknown) =>
  encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}
function streaming(
  start: (controller: ReadableStreamDefaultController<Uint8Array>) => void,
) {
  return new NativeResponse(new ReadableStream<Uint8Array>({ start }), {
    headers: { "content-type": "text/event-stream" },
  });
}

/** The events of a computer step the server ran in the run: the call, then its result. */
function serverStep(
  toolCallId: string,
  name: string,
  args: Record<string, unknown>,
  parentMessageId: string,
  result: Record<string, unknown>,
): unknown[] {
  return [
    {
      type: "TOOL_CALL_START",
      toolCallId,
      toolCallName: name,
      parentMessageId,
    },
    { type: "TOOL_CALL_ARGS", toolCallId, delta: JSON.stringify(args) },
    { type: "TOOL_CALL_END", toolCallId },
    {
      type: "TOOL_CALL_RESULT",
      messageId: `result-${toolCallId}`,
      toolCallId,
      role: "tool",
      content: JSON.stringify(result),
    },
  ];
}
const said = (messageId: string, text: string) => [
  { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
  { type: "TEXT_MESSAGE_CONTENT", messageId, delta: text },
  { type: "TEXT_MESSAGE_END", messageId },
];

/** The thread as it stands once the server has run both steps and answered. */
function wholeTurn(person: Message[]): Message[] {
  return [
    ...person,
    {
      id: "about",
      role: "assistant",
      content: ABOUT_TO,
      toolCalls: [
        {
          id: "save",
          type: "function",
          function: {
            name: "computer_write_file",
            arguments: JSON.stringify({ path: SAVED, contents: "1000\n234" }),
          },
        },
      ],
    },
    {
      id: "result-save",
      role: "tool",
      toolCallId: "save",
      content: JSON.stringify({ ok: true, path: SAVED, bytes: 8 }),
    },
    {
      id: "adds",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "add",
          type: "function",
          function: {
            name: "computer_run_command",
            arguments: JSON.stringify({ command: COMMAND }),
          },
        },
      ],
    },
    {
      id: "result-add",
      role: "tool",
      toolCallId: "add",
      content: JSON.stringify({ ok: true, exitCode: 0, stdout: PRINTED }),
    },
    { id: "done", role: "assistant", content: DONE },
  ];
}

/** A join: the thread so far, then the live run's events as they come until it ends; or the last run. */
function connect(): Response {
  if (!live) {
    const runId = lastRun ?? "join";
    return sse([
      { type: "RUN_STARTED", threadId: channel.threadId, runId },
      { type: "MESSAGES_SNAPSHOT", messages: stored },
      { type: "RUN_FINISHED", threadId: channel.threadId, runId },
    ]);
  }
  const following = live;
  return streaming((controller) => {
    controller.enqueue(
      frame({
        type: "RUN_STARTED",
        threadId: channel.threadId,
        runId: following.runId,
      }),
    );
    controller.enqueue(frame({ type: "MESSAGES_SNAPSHOT", messages: stored }));
    for (const event of following.events) controller.enqueue(frame(event));
    following.followers.add(controller);
  });
}

/** One event of the live run, to every join following it. */
function emit(event: unknown) {
  if (!live) throw new Error("No run is live");
  live.events.push(event);
  for (const follower of live.followers) {
    try {
      follower.enqueue(frame(event));
    } catch {
      // A join the page let go of is no longer listening.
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
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect")) return connect();
      const inbox =
        asked.length > 0
          ? approvalInboxResponse(url, { requests: asked })
          : undefined;
      if (inbox) return inbox;
      if (url.pathname.endsWith("/run")) {
        const body = RunAgentInputSchema.parse(await request.json());
        runs.push(body);
        return onRun(body);
      }
      if (/\/agent\/[^/]+\/stop\//.test(url.pathname)) {
        stops.push(url.pathname);
        return stopRefused
          ? NativeResponse.json(
              { error: "Thread access denied" },
              { status: 403 },
            )
          : NativeResponse.json({ stopped: true });
      }
      const thread = url.pathname.match(/\/threads\/([^/]+)\/messages$/);
      if (thread) {
        // As slow as every other answer of a slow server, and read as it stands when it answers.
        await after(slowAnswers(), request.signal);
        // Only the conversation's own thread is kept here. A subagent's thread is its own, as the
        // store keeps it, never the conversation's messages again: none is kept, so none is found.
        return decodeURIComponent(thread[1] ?? "") === channel.threadId
          ? NativeResponse.json({ messages: stored })
          : NativeResponse.json({ error: "Not found" }, { status: 404 });
      }
      // Which run is going in the conversation, as a join token names it.
      const ran = url.pathname.match(
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/runs\/([^/]+)$/,
      );
      const joinTokens =
        url.pathname ===
        `/api/v2/organizations/default/conversations/${channel.id}/join-tokens`;
      // The server answers about the moment it answers, however long that took.
      if (joinTokens || ran) await after(slowAnswers(), init?.signal ?? null);
      // The service that carries live channels not answering the server, as the API says so.
      if (joinTokens && joinsRefused())
        return NativeResponse.json(
          {
            type: "https://open.bot/errors/live-channels-unavailable",
            title: "Live updates aren't available right now.",
            status: 502,
            detail: "Live updates aren't available right now. Try again.",
            code: "LIVE_CHANNELS_UNAVAILABLE",
            category: "unavailable",
            retryable: true,
          },
          {
            status: 502,
            headers: { "content-type": "application/problem+json" },
          },
        );
      // A thread nothing has run in yet: the spec's 409, as the server answers it.
      if (
        joinTokens &&
        notStartedWhileEmpty &&
        !live &&
        lastRun === null &&
        stored.length === 0
      )
        return NativeResponse.json(
          {
            type: "https://open.bot/errors/conversation-not-started",
            title: "No Bot has run in this conversation yet.",
            status: 409,
            detail: "No Bot has run in this conversation yet.",
            code: "CONVERSATION_NOT_STARTED",
            category: "conflict",
            retryable: false,
          },
          {
            status: 409,
            headers: { "content-type": "application/problem+json" },
          },
        );
      if (joinTokens)
        return NativeResponse.json(
          {
            joinToken: "jt",
            expiresAt: "2026-11-26T00:00:30.000Z",
            threadId: channel.threadId,
            runId: live?.runId ?? null,
            realtime: { clientUrl: "ws://localhost/client", topic: "thread" },
          },
          { status: 201 },
        );
      // How a run ended, as getConversationRun answers: not found for a run with no ending kept.
      if (ran) {
        const runId = decodeURIComponent(ran[1] ?? "");
        const outcome = endings.get(runId);
        if (outcome)
          return NativeResponse.json({
            run: { id: runId, outcome, endedAt: "2026-11-26T00:01:00.000Z" },
          });
        // A run the server started has its row from its start, and no ending until one is written.
        if (
          live?.runId === runId ||
          lastRun === runId ||
          runs.some((run) => run.runId === runId)
        )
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
      const bots = answerBotsList(url, init, { visible: [] });
      if (bots) return bots;
      if (url.pathname === botPath(BOT))
        return NativeResponse.json({
          bot: { id: BOT, visibility: "public", canManage: true },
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
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/refused-turns$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({ refusedTurns: [], nextCursor: null });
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
let period = quietRunPeriod.ms;
const times = { ...askTimes };
/**
 * Every time the page keeps while it watches a run, at one scale: the quiet period, how long the
 * server is given to answer, and how soon it is asked again. Over 150, the quiet period is 300 ms.
 */
function atScale(scale: number) {
  quietRunPeriod.ms = QUIET_RUN_MS / scale;
  askTimes.answerMs = LIVENESS_ANSWER_MS / scale;
  askTimes.retryMs = UNANSWERED_RETRY_MS / scale;
  askTimes.endingRetryMs = RUN_ENDING_RETRY_MS / scale;
}
beforeEach(() => {
  period = quietRunPeriod.ms;
  atScale(150);
  slowAnswers = () => 0;
  joinsRefused = () => false;
  notStartedWhileEmpty = false;
  runs = [];
  stored = [];
  endings = new Map();
  lastRun = null;
  live = null;
  stepsRunHere = 0;
  asked = [];
  stops = [];
  stopRefused = false;
  sessionStorage.clear();
  queryClient.clear();
  queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: channel.lastMessageAt ?? "",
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
  cleanup();
  // A line a test opened is remembered for the page: the next test's starts folded.
  forgetOpenedLines();
});

/**
 * Until the turn's steps, opened as a person opens them, say `words`: a folded step draws what it
 * holds once it is opened, and the steps come in as the run streams.
 */
async function stepSays(
  view: ReturnType<typeof render>,
  words: string | RegExp,
  timeout = 15_000,
) {
  await waitFor(
    () => {
      openEveryFold(view.container);
      view.getByText(words, { exact: typeof words === "string" });
    },
    { timeout },
  );
}
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/**
 * The computer's steps as the page registers them: drawn from their result, and a handler this page
 * would run them with. A server that runs them in the run answers them there, so it never runs.
 */
function ComputerStep({ name }: { name: string }) {
  useFrontendTool({
    name,
    description: "A computer step.",
    parameters: z.object({}).passthrough(),
    handler: async () => {
      stepsRunHere += 1;
      return { ok: false, reason: "Not run here." };
    },
    render: ({ result }) => (
      <p>{`${name} answered ${typeof result === "string" ? result : "nothing yet"}`}</p>
    ),
  });
  return null;
}
function ComputerSteps() {
  return (
    <>
      <ComputerStep name="computer_write_file" />
      <ComputerStep name="computer_run_command" />
    </>
  );
}

/** The conversation as the roster has it: its work too, which the socket keeps up to date. */
function app(shown: AgentChannel = channel) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ComputerSteps />
        <ChannelChat channel={shown} runtimeAgentId={BOT} />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

/** The conversation's work while the server carries the person's turn on. */
const CARRYING: AgentChannel = {
  ...channel,
  work: [
    {
      kind: "turn",
      key: "turn-1",
      botId: BOT,
      botName: "Carried Bot",
      since: "2026-11-26T00:00:00.000Z",
    } as never,
  ],
};

async function send(view: ReturnType<typeof render>, text: string) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(await view.findByRole("textbox", { name: "Message" }), text);
  await user.click(view.getByRole("button", { name: "Send message" }));
}

test("a turn the server carried on while this page slept shows every step and the answer, with no stopped notice", async () => {
  onRun = (input) => {
    const person = input.messages.filter((message) => message.role === "user");
    stored = [...person];
    // On the server: the run took the first step and stopped part way through the second, its
    // server gone. Another server carried the turn on in a run of its own, ran the step and answered.
    stored = wholeTurn(person);
    endings.set("carried-on", "succeeded");
    lastRun = "carried-on";
    // What reached this page, which slept: the start, the first step with its result, and the
    // second step asked for. Then nothing, ever.
    const heard = [
      { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
      ...said("about", ABOUT_TO),
      ...serverStep(
        "save",
        "computer_write_file",
        { path: SAVED, contents: "1000\n234" },
        "about",
        { ok: true, path: SAVED, bytes: 8 },
      ),
      {
        type: "TOOL_CALL_START",
        toolCallId: "add",
        toolCallName: "computer_run_command",
        parentMessageId: "adds",
      },
    ];
    return streaming((controller) => {
      for (const event of heard) controller.enqueue(frame(event));
    });
  };
  const view = render(app());
  await send(view, ASKED);

  expect(await view.findByText(DONE, {}, { timeout: 15_000 })).toBeTruthy();
  await waitFor(
    () =>
      expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
    { timeout: 15_000 },
  );
  // Every step, drawn from the result the server gave it, as it reads opened.
  await stepSays(view, SAVED);
  await stepSays(view, PRINTED);
  // No notice, no Continue, and nothing run here or asked of the Bot again.
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(view.queryByText(RUN_ENDED_UNHEARD)).toBeNull();
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  expect(stepsRunHere).toBe(0);
  expect(runs).toHaveLength(1);
}, 30_000);

test("a turn the server carries on in a run of its own is followed here while it works, to its answer", async () => {
  let finish = () => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  onRun = (input) => {
    const person = input.messages.filter((message) => message.role === "user");
    const whole = wholeTurn(person);
    // The run took the first step and ended there, its server leaving: another server carries the
    // turn on in a run of its own, which this page's run does not bring.
    stored = whole.slice(0, person.length + 2);
    endings.set(input.runId, "succeeded");
    live = { runId: "carried-on", events: [], followers: new Set() };
    void (async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      for (const event of serverStep(
        "add",
        "computer_run_command",
        { command: COMMAND },
        "adds",
        { ok: true, exitCode: 0, stdout: PRINTED },
      ))
        emit(event);
      await finished;
      for (const event of said("done", DONE)) emit(event);
      stored = whole;
      endings.set("carried-on", "succeeded");
      emit({
        type: "RUN_FINISHED",
        threadId: channel.threadId,
        runId: "carried-on",
      });
      endLive();
    })();
    return sse([
      { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
      ...said("about", ABOUT_TO),
      ...serverStep(
        "save",
        "computer_write_file",
        { path: SAVED, contents: "1000\n234" },
        "about",
        { ok: true, path: SAVED, bytes: 8 },
      ),
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ]);
  };
  const view = render(app());
  await send(view, ASKED);

  // The server's run streams in here: its step, drawn from its result, while the Bot still works.
  await stepSays(view, PRINTED);
  expect(view.getByRole("button", { name: "Stop the Bot" })).toBeTruthy();
  expect(view.queryByText(DONE)).toBeNull();

  finish();
  expect(await view.findByText(DONE, {}, { timeout: 15_000 })).toBeTruthy();
  await waitFor(
    () =>
      expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
    { timeout: 15_000 },
  );
  await stepSays(view, SAVED);
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(stepsRunHere).toBe(0);
  expect(runs).toHaveLength(1);
}, 30_000);

/*
 * The connection this page's run came through is lost (a phone's drops, or the server it came
 * through leaves), and its stream ends in an error, while the run goes on on the server to its
 * answer. The page rejoins and follows it, and says nothing of a failure.
 */
test("a run whose stream is lost here while it goes on is rejoined and followed to its answer, with no failure said", async () => {
  const LOST = "The connection to OpenBot was lost.";
  onRun = (input) => {
    const person = input.messages.filter((message) => message.role === "user");
    const whole = wholeTurn(person);
    stored = whole.slice(0, person.length + 2);
    // The same run, still going on the server once this page's stream of it has ended.
    live = { runId: input.runId, events: [], followers: new Set() };
    void (async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      for (const event of serverStep(
        "add",
        "computer_run_command",
        { command: COMMAND },
        "adds",
        { ok: true, exitCode: 0, stdout: PRINTED },
      ))
        emit(event);
      for (const event of said("done", DONE)) emit(event);
      stored = whole;
      endings.set(input.runId, "succeeded");
      emit({
        type: "RUN_FINISHED",
        threadId: channel.threadId,
        runId: input.runId,
      });
      endLive();
    })();
    return sse([
      { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
      ...said("about", ABOUT_TO),
      ...serverStep(
        "save",
        "computer_write_file",
        { path: SAVED, contents: "1000\n234" },
        "about",
        { ok: true, path: SAVED, bytes: 8 },
      ),
      { type: "RUN_ERROR", message: LOST, code: "connection_lost" },
    ]);
  };
  const view = render(app());
  await send(view, ASKED);

  expect(await view.findByText(DONE, {}, { timeout: 15_000 })).toBeTruthy();
  await waitFor(
    () =>
      expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
    { timeout: 15_000 },
  );
  await stepSays(view, PRINTED);
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(view.queryByText(LOST)).toBeNull();
  expect(stepsRunHere).toBe(0);
  expect(runs).toHaveLength(1);
}, 30_000);

/*
 * FOUND ON OPENBOT CLOUD, in a phone's browser. A long answer stopped reaching the page about a
 * minute in, on a step still "In progress", with Stop up. The stream it came by was never closed and
 * never failed: it just brought nothing more. The run went on for thirteen minutes on the server and
 * answered, and all that time the page asked the server, heard "a run is going", and waited on a
 * stream that would bring nothing. Now a run going that this page cannot hear is joined again: what
 * it missed is replayed and the rest streams in, while the run is still working.
 */
test("a run going on the server whose stream here goes silent is joined again, and shows its steps while it works", async () => {
  let finish = () => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  onRun = (input) => {
    const person = input.messages.filter((message) => message.role === "user");
    const whole = wholeTurn(person);
    stored = [...person];
    live = { runId: input.runId, events: [], followers: new Set() };
    const heard = [
      { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
      ...said("about", ABOUT_TO),
      {
        type: "TOOL_CALL_START",
        toolCallId: "save",
        toolCallName: "computer_write_file",
        parentMessageId: "about",
      },
    ];
    // On the server the run goes on: the step it was on answers, the next one runs. None of it
    // reaches this page's stream, which stays open and silent.
    void (async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      stored = whole.slice(0, person.length + 2);
      for (const event of serverStep(
        "add",
        "computer_run_command",
        { command: COMMAND },
        "adds",
        { ok: true, exitCode: 0, stdout: PRINTED },
      ))
        emit(event);
      await finished;
      for (const event of said("done", DONE)) emit(event);
      stored = whole;
      endings.set(input.runId, "succeeded");
      emit({
        type: "RUN_FINISHED",
        threadId: channel.threadId,
        runId: input.runId,
      });
      endLive();
    })();
    return streaming((controller) => {
      for (const event of heard) controller.enqueue(frame(event));
    });
  };
  const view = render(app());
  await send(view, ASKED);

  // While the server's run still works: both steps, drawn from their results, and Stop still up.
  await stepSays(view, PRINTED);
  await stepSays(view, SAVED);
  expect(view.getByRole("button", { name: "Stop the Bot" })).toBeTruthy();
  expect(view.queryByText(DONE)).toBeNull();
  // Nothing said of a stop, and the run was not stopped: it is the server's still.
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(view.queryByText(RUN_ENDED_UNHEARD)).toBeNull();
  expect(stops).toHaveLength(0);

  finish();
  expect(await view.findByText(DONE, {}, { timeout: 15_000 })).toBeTruthy();
  await waitFor(
    () =>
      expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
    { timeout: 15_000 },
  );
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(view.queryByText(RUN_ENDED_UNHEARD)).toBeNull();
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  expect(stepsRunHere).toBe(0);
  expect(runs).toHaveLength(1);
}, 30_000);

/*
 * FOUND ON OPENBOT CLOUD, in OpenBot Desktop's window. A Bot asked to summarize meeting transcripts
 * handed the work to five subagents at once. Subagents work on the server in threads of their own,
 * so nothing of the run reached the page for minutes, and while they worked the server took 10 to 30
 * seconds to answer anything. The run succeeded, twice, and both times the page said "The Bot
 * stopped before it finished" with Continue, and never told Desktop the Bot had finished.
 *
 * Played here at a hundredth of the time: the page's own times (`atScale`), the subagents' minutes,
 * and the seconds the server takes to answer.
 */
const SCALE = 100;
const seconds = (count: number) => (count * 1000) / SCALE;
const PARTS = ["garlic", "leeks", "onions"];
const SUMMED = "Garlic goes in in October, leeks in April, onions in March.";

/** The run's start as the page hears it: what the Bot says, and a subagent for each part. */
function handsOut(): unknown[] {
  return [
    ...said("about", "I'll give each crop to a subagent."),
    ...PARTS.flatMap((part) => [
      {
        type: "TOOL_CALL_START",
        toolCallId: `sub-${part}`,
        toolCallName: "run_subagent",
        parentMessageId: "about",
      },
      {
        type: "TOOL_CALL_ARGS",
        toolCallId: `sub-${part}`,
        delta: JSON.stringify({ task: `When to plant ${part}` }),
      },
      { type: "TOOL_CALL_END", toolCallId: `sub-${part}` },
    ]),
  ];
}
/** What the subagents found, once they have all finished, and the Bot's answer. */
function reportsBack(): unknown[] {
  return [
    ...PARTS.map((part) => ({
      type: "TOOL_CALL_RESULT",
      messageId: `result-sub-${part}`,
      toolCallId: `sub-${part}`,
      role: "tool",
      content: JSON.stringify({ report: `Plant ${part} in season.` }),
    })),
    ...said("done", SUMMED),
  ];
}
function summedTurn(person: Message[]): Message[] {
  return [
    ...person,
    {
      id: "about",
      role: "assistant",
      content: "I'll give each crop to a subagent.",
      toolCalls: PARTS.map((part) => ({
        id: `sub-${part}`,
        type: "function" as const,
        function: {
          name: "run_subagent",
          arguments: JSON.stringify({ task: `When to plant ${part}` }),
        },
      })),
    },
    ...PARTS.map((part) => ({
      id: `result-sub-${part}`,
      role: "tool" as const,
      toolCallId: `sub-${part}`,
      content: JSON.stringify({ report: `Plant ${part} in season.` }),
    })),
    { id: "done", role: "assistant", content: SUMMED },
  ];
}

/**
 * A run that hands its work to subagents for `wave`, saying nothing meanwhile, then answers. This
 * page's own stream of it stays open and follows it, as every join does; `written` is how long after
 * the run's end the server writes how it ended.
 */
/** When the run last handed its work to subagents. */
let handedOutAt = 0;
function subagentRun(wave: number, written = 0) {
  onRun = (input) => {
    const person = input.messages.filter((message) => message.role === "user");
    stored = [...person];
    handedOutAt = Date.now();
    live = { runId: input.runId, events: handsOut(), followers: new Set() };
    const following = live;
    void (async () => {
      await new Promise((resolve) => setTimeout(resolve, wave));
      // Over already, when the test is.
      if (live !== following) return;
      for (const event of reportsBack()) emit(event);
      stored = summedTurn(person);
      emit({
        type: "RUN_FINISHED",
        threadId: channel.threadId,
        runId: input.runId,
      });
      endLive();
      setTimeout(() => endings.set(input.runId, "succeeded"), written);
    })();
    return streaming((controller) => {
      controller.enqueue(
        frame({
          type: "RUN_STARTED",
          threadId: input.threadId,
          runId: input.runId,
        }),
      );
      for (const event of following.events) controller.enqueue(frame(event));
      following.followers.add(controller);
    });
  };
}

/** The turn ended on the Bot's answer, with nothing saying it stopped, and nothing run twice. */
async function answeredWithNoNotice(view: ReturnType<typeof render>) {
  const notice = () =>
    view.queryByTestId("transcript-stopped")?.textContent ?? null;
  await waitFor(
    () => expect(view.queryByText(SUMMED) ?? notice()).toBeTruthy(),
    { timeout: 25_000 },
  );
  expect(notice()).toBeNull();
  view.getByText(SUMMED);
  await waitFor(
    () =>
      expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
    { timeout: 15_000 },
  );
  // Long enough for anything still deciding how the turn went to have said so.
  await new Promise((resolve) => setTimeout(resolve, seconds(30)));
  expect(notice()).toBeNull();
  expect(view.queryByText(RUN_ENDED_UNHEARD)).toBeNull();
  expect(view.queryByText(RUN_UNREACHABLE)).toBeNull();
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  expect(stops).toHaveLength(0);
  expect(runs).toHaveLength(1);
}

test("a run whose subagents work for minutes on a server slow to answer ends with its answer, and no notice", async () => {
  atScale(SCALE);
  // Three minutes of subagents, four quiet periods.
  subagentRun(seconds(180));
  // The server answers in 5 seconds for the subagents' first minute, and in 25 after that, until
  // half a minute after they are done.
  slowAnswers = () => {
    const since = Date.now() - handedOutAt;
    return since > seconds(60) && since < seconds(210)
      ? seconds(25)
      : seconds(5);
  };
  const view = render(app());
  await send(view, "When should I plant garlic, leeks and onions?");
  await answeredWithNoNotice(view);
}, 60_000);

test("a run heard to its end, whose ending the server writes late, is shown finished", async () => {
  atScale(SCALE);
  // A minute of subagents, then the run's end reaches the page at once, and the server's record of
  // how it ended is written ten seconds after.
  subagentRun(seconds(60), seconds(10));
  const view = render(app());
  await send(view, "When should I plant garlic, leeks and onions?");
  await answeredWithNoNotice(view);
}, 60_000);

test("a run the page lost touch with while it went on is followed again, to its answer", async () => {
  atScale(SCALE);
  subagentRun(seconds(180));
  // From the subagents' first minute to their third, the server can't say which run is going (the
  // service behind live channels is not answering it), though it answers how a run stands.
  joinsRefused = () => {
    const since = Date.now() - handedOutAt;
    return live !== null && since > seconds(60) && since < seconds(150);
  };
  const view = render(app());
  await send(view, "When should I plant garlic, leeks and onions?");
  await answeredWithNoNotice(view);
}, 60_000);

/*
 * The server hands a long turn to a fresh run when the server running it leaves, and between the two
 * no run is going. The conversation's work says the server is still carrying the turn (`turn`), so
 * the conversation stays working through the gap, a message typed then waits, and the next run is
 * followed to the answer when it starts.
 */
test("between two runs of a turn the server carries, the conversation stays working and follows the next run to its answer", async () => {
  let whole: Message[] = [];
  onRun = (input) => {
    const person = input.messages.filter((message) => message.role === "user");
    whole = wholeTurn(person);
    stored = whole.slice(0, person.length + 2);
    endings.set(input.runId, "succeeded");
    return sse([
      { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
      ...said("about", ABOUT_TO),
      ...serverStep(
        "save",
        "computer_write_file",
        { path: SAVED, contents: "1000\n234" },
        "about",
        { ok: true, path: SAVED, bytes: 8 },
      ),
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ]);
  };
  const view = render(app());
  await send(view, ASKED);
  await stepSays(view, /computer_write_file answered .*numbers\.txt/);
  // The socket says the server is carrying the turn on; no run is going yet.
  view.rerender(app(CARRYING));
  await new Promise((resolve) => setTimeout(resolve, 800));
  // Still working, and nothing says it stopped.
  expect(view.getByRole("log").getAttribute("aria-busy")).toBe("true");
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(view.queryByText(/running a routine/)).toBeNull();

  // The next run starts on the server, and streams in here.
  live = { runId: "carried-on", events: [], followers: new Set() };
  await waitFor(() => expect(live?.followers.size ?? 0).toBeGreaterThan(0), {
    timeout: 15_000,
  });
  for (const event of serverStep(
    "add",
    "computer_run_command",
    { command: COMMAND },
    "adds",
    { ok: true, exitCode: 0, stdout: PRINTED },
  ))
    emit(event);
  for (const event of said("done", DONE)) emit(event);
  stored = whole;
  endings.set("carried-on", "succeeded");
  emit({
    type: "RUN_FINISHED",
    threadId: channel.threadId,
    runId: "carried-on",
  });
  endLive();
  expect(await view.findByText(DONE, {}, { timeout: 15_000 })).toBeTruthy();
  await stepSays(view, PRINTED);

  // The turn is over: the conversation is free again.
  view.rerender(app());
  await waitFor(
    () => expect(view.getByRole("log").getAttribute("aria-busy")).toBe("false"),
    { timeout: 15_000 },
  );
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(stepsRunHere).toBe(0);
  expect(runs).toHaveLength(1);
}, 30_000);

/*
 * FOUND IN THE END-TO-END TEST of a Chief of Staff's first look. Set up opens its conversation, empty,
 * and the server starts the check-in in it: a run nobody on this page started. The run finished on the
 * server while the page stayed blank until a reload. The conversation's work lists the turn as it
 * starts (the server's half of the fix), and the page joins the run from that: its working line, then
 * the Bot's own words as they stream, with nothing in the person's name and no reload.
 */
test("an empty conversation the server starts a turn in shows it working, then the Bot's words as they stream, with no reload", async () => {
  const OPENING = "Here are 2 things I can take care of:";
  const view = render(app({ ...channel, lastMessageAt: null }));
  // Opened, joined, and nothing in it yet.
  await waitFor(
    () => expect(view.getByRole("log").getAttribute("aria-busy")).toBe("false"),
    { timeout: 15_000 },
  );

  // The server starts the check-in, and the conversation's work says so.
  live = { runId: "first-look", events: [], followers: new Set() };
  view.rerender(app({ ...CARRYING, lastMessageAt: null }));
  await waitFor(() => expect(live?.followers.size ?? 0).toBeGreaterThan(0), {
    timeout: 15_000,
  });
  // Working, as the app shows any run going.
  expect(view.getByRole("log").getAttribute("aria-busy")).toBe("true");

  // The Bot's words stream in while it still works.
  for (const event of said("opening", OPENING)) emit(event);
  expect(await view.findByText(OPENING, {}, { timeout: 15_000 })).toBeTruthy();
  expect(view.getByRole("log").getAttribute("aria-busy")).toBe("true");

  stored = [{ id: "opening", role: "assistant", content: OPENING }];
  endings.set("first-look", "succeeded");
  emit({
    type: "RUN_FINISHED",
    threadId: channel.threadId,
    runId: "first-look",
  });
  endLive();
  // Over: the conversation is free, and still shows what the Bot said.
  view.rerender(app({ ...channel, lastMessageAt: null }));
  await waitFor(
    () => expect(view.getByRole("log").getAttribute("aria-busy")).toBe("false"),
    { timeout: 15_000 },
  );
  expect(view.getByText(OPENING)).toBeTruthy();
  // The page asked the Bot nothing itself: the run was the server's.
  expect(runs).toHaveLength(0);
}, 30_000);

/*
 * FOUND IN THE END-TO-END TEST OF THE CHIEF OF STAFF, AGAIN (2026-12-08). The server says the turn is
 * going as it takes the turn, before it has built the Bot and begun its run, so the page that heard it
 * at once asked for the run and heard there was none. It asked again only when the roster next changed
 * or the 45 s quiet period went by, and a first look that ran 73 s streamed nothing for most of it.
 * Here the page is opened on the empty conversation just before the server starts (the server refuses
 * a join token for a thread nothing has run in, as it does), the work arrives, and the run begins a
 * moment later. The quiet period is the real one, so the old wait would miss the whole run.
 *
 * And a routine firing into the conversation, which the work lists as the routine it is: the page
 * showed "running a routine" and none of its words until the run was over.
 */
async function serverStartsWhileOpen(work: AgentChannel["work"]) {
  notStartedWhileEmpty = true;
  quietRunPeriod.ms = QUIET_RUN_MS;
  const OPENING = "Here are 3 things that need you today:";
  const empty: AgentChannel = { ...channel, lastMessageAt: null };
  const view = render(app(empty));
  await waitFor(
    () => expect(view.getByRole("log").getAttribute("aria-busy")).toBe("false"),
    { timeout: 15_000 },
  );

  // The server takes the turn and says so; its run begins once the Bot is built.
  view.rerender(app({ ...empty, work }));
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  live = { runId: "first-look", events: [], followers: new Set() };

  // Joined within a few seconds of the run beginning, not a quiet period later.
  await waitFor(() => expect(live?.followers.size ?? 0).toBeGreaterThan(0), {
    timeout: 8_000,
  });
  for (const event of said("opening", OPENING)) emit(event);
  expect(await view.findByText(OPENING, {}, { timeout: 5_000 })).toBeTruthy();
  expect(view.getByRole("log").getAttribute("aria-busy")).toBe("true");

  stored = [{ id: "opening", role: "assistant", content: OPENING }];
  endings.set("first-look", "succeeded");
  emit({
    type: "RUN_FINISHED",
    threadId: channel.threadId,
    runId: "first-look",
  });
  endLive();
  view.rerender(app(empty));
  await waitFor(
    () => expect(view.getByRole("log").getAttribute("aria-busy")).toBe("false"),
    { timeout: 15_000 },
  );
  expect(view.getByText(OPENING)).toBeTruthy();
  // Nothing asked of the Bot from here: the run was the server's.
  expect(runs).toHaveLength(0);
}

test("a check-in the server starts in a conversation opened just before streams from its first words, with no reload", async () => {
  await serverStartsWhileOpen(CARRYING.work);
}, 40_000);

test("a routine firing into an open conversation streams its words as it runs, with no reload", async () => {
  await serverStartsWhileOpen([
    {
      kind: "routine",
      key: "routine-run-1",
      routineId: "routine-1",
      botId: BOT,
      botName: "Carried Bot",
      since: "2026-11-26T00:00:00.000Z",
    },
  ]);
}, 40_000);

/*
 * FOUND ON OPENBOT CLOUD (Travis, dogfooding). The server running a turn went away: this page's next
 * request got no answer and the turn said "The Bot stopped before it finished because OpenBot's
 * backend stopped answering", with Continue. Another server took the turn up (`carried-turn-claimed`)
 * and the conversation's work said so, but the notice stayed over it, and Continue, refused while the
 * server had the turn, did nothing at all. While the server carries the turn the conversation reads
 * as working, with no notice and no Continue, and a turn it carries to its answer says nothing of
 * having stopped.
 */
test("a turn cut off here that the server carries on reads as working, with no notice or Continue, and ends on its answer", async () => {
  let whole: Message[] = [];
  let asked = 0;
  onRun = (input) => {
    asked += 1;
    // The page's next request, carrying the step's result: the server it went to is gone.
    if (asked > 1) throw new TypeError("Failed to fetch");
    const person = input.messages.filter((message) => message.role === "user");
    whole = wholeTurn(person);
    stored = whole.slice(0, person.length + 1);
    endings.set(input.runId, "succeeded");
    // The run ends on a step this page takes, as a step on the person's computer does.
    return sse([
      { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
      ...said("about", ABOUT_TO),
      {
        type: "TOOL_CALL_START",
        toolCallId: "save",
        toolCallName: "computer_write_file",
        parentMessageId: "about",
      },
      {
        type: "TOOL_CALL_ARGS",
        toolCallId: "save",
        delta: JSON.stringify({ path: SAVED, contents: "1000\n234" }),
      },
      { type: "TOOL_CALL_END", toolCallId: "save" },
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ]);
  };
  const view = render(app());
  await send(view, ASKED);
  const notice = await view.findByTestId(
    "transcript-stopped",
    {},
    { timeout: 15_000 },
  );
  expect(notice.textContent).toContain(TURN_CUT_OFF);
  expect(within(notice).getByRole("button", { name: "Continue" })).toBeTruthy();
  expect(runs).toHaveLength(2);

  // Another server takes the turn up: the conversation's work says so, before its run starts.
  view.rerender(app(CARRYING));
  await waitFor(() =>
    expect(view.queryByTestId("transcript-stopped")).toBeNull(),
  );
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  expect(view.getByRole("log").getAttribute("aria-busy")).toBe("true");
  expect(view.getByRole("button", { name: "Stop the Bot" })).toBeTruthy();

  // Its run streams in here, to the answer.
  live = { runId: "carried-on", events: [], followers: new Set() };
  await waitFor(() => expect(live?.followers.size ?? 0).toBeGreaterThan(0), {
    timeout: 15_000,
  });
  // Still working, and still nothing says it stopped.
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  for (const event of serverStep(
    "add",
    "computer_run_command",
    { command: COMMAND },
    "adds",
    { ok: true, exitCode: 0, stdout: PRINTED },
  ))
    emit(event);
  for (const event of said("done", DONE)) emit(event);
  stored = whole;
  endings.set("carried-on", "succeeded");
  emit({
    type: "RUN_FINISHED",
    threadId: channel.threadId,
    runId: "carried-on",
  });
  endLive();
  expect(await view.findByText(DONE, {}, { timeout: 15_000 })).toBeTruthy();

  // The server is done: free again, and the turn it finished does not say it stopped.
  view.rerender(app());
  await waitFor(
    () => expect(view.getByRole("log").getAttribute("aria-busy")).toBe("false"),
    { timeout: 15_000 },
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  // Nothing asked of the Bot again from here.
  expect(runs).toHaveLength(2);
}, 30_000);

/*
 * Stop works at every moment of a turn the server carries, the gap between two runs included, where
 * no run is going for a Stop to reach. It asks the server to stop the turn in the thread, and the
 * conversation stops reading as working at once, with nothing saying the Bot stopped on its own.
 */
/** A turn the server carries, between its runs, with Stop up and pressed. */
async function stopInTheGap() {
  onRun = (input) => {
    const person = input.messages.filter((message) => message.role === "user");
    stored = wholeTurn(person).slice(0, person.length + 2);
    endings.set(input.runId, "succeeded");
    return sse([
      { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
      ...said("about", ABOUT_TO),
      ...serverStep(
        "save",
        "computer_write_file",
        { path: SAVED, contents: "1000\n234" },
        "about",
        { ok: true, path: SAVED, bytes: 8 },
      ),
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ]);
  };
  const view = render(app());
  await send(view, ASKED);
  await stepSays(view, /computer_write_file answered .*numbers\.txt/);
  view.rerender(app(CARRYING));
  // No run is going, and the person can still stop the turn.
  const stop = await view.findByRole(
    "button",
    { name: "Stop the Bot" },
    { timeout: 15_000 },
  );
  stops = [];
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(stop);
  // The server is asked to stop the turn in this thread.
  await waitFor(() => expect(stops.length).toBeGreaterThan(0), {
    timeout: 5_000,
  });
  expect(
    stops.every((path) => path.endsWith(`/stop/${channel.threadId}`)),
  ).toBe(true);
  return view;
}

test("Stop between two runs of a turn the server carries stops the turn, and the conversation is free at once", async () => {
  const view = await stopInTheGap();
  await waitFor(
    () => expect(view.getByRole("log").getAttribute("aria-busy")).toBe("false"),
    { timeout: 5_000 },
  );
  expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull();
  // Said once as stopped, quietly: a status, never an alert (turn-ending-notice.test.tsx).
  const said = await view.findByRole("group", { name: "How the turn ended" });
  expect(said.getAttribute("data-ending")).toBe("stopped");
  expect(within(said).queryByRole("alert")).toBeNull();
  expect(view.getAllByTestId("transcript-stopped")).toHaveLength(1);
  expect(runs).toHaveLength(1);
}, 30_000);

test("a Stop the server refuses says so, and the turn it didn't stop still reads as working", async () => {
  stopRefused = true;
  const view = await stopInTheGap();
  const said = await view.findByTestId(
    "transcript-stopped",
    {},
    { timeout: 5_000 },
  );
  // The person's words, never the runtime's ("Thread access denied").
  expect(said.textContent).toContain("Couldn't stop the Bot. Try again.");
  expect(said.textContent).not.toContain("Thread access denied");
  expect(view.getByRole("log").getAttribute("aria-busy")).toBe("true");
  expect(view.getByRole("button", { name: "Stop the Bot" })).toBeTruthy();
}, 30_000);

/*
 * A STEP THE PERSON ALLOWED WHILE THE BOT WAS BUSY. The server finishes it once the conversation is
 * free, up to half an hour later, and lists it as a turn it carries until then. The page counted ten
 * minutes from the answer, and then read as at rest over a step still to come.
 */
const allowed = (minutesAgo: number) => ({
  id: "allowed-step",
  status: "approved",
  decision: "allow_once",
  decidedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  action: {
    botId: BOT,
    toolRef: "computer/computer_run_command",
    effect: "write",
    scope: "computer",
    threadId: channel.threadId,
    toolCallId: "add",
    args: { command: COMMAND },
    target: {},
  },
});
/** The conversation's work while the allowed step waits, as the server lists it. */
const WAITING: AgentChannel = {
  ...channel,
  work: CARRYING.work?.map((entry) => ({
    ...entry,
    key: "approval:allowed-step",
  })),
};

test("a step allowed long ago that the server still lists reads as working, with Stop, until the server is done with it", async () => {
  stored = wholeTurn([{ id: "ask", role: "user", content: ASKED }]);
  lastRun = "asked";
  endings.set("asked", "succeeded");
  asked = [allowed(25)];
  const view = render(app(WAITING));
  await view.findByText(DONE, {}, { timeout: 15_000 });
  await waitFor(() =>
    expect(view.getByRole("log").getAttribute("aria-busy")).toBe("true"),
  );
  expect(view.getByRole("button", { name: "Stop the Bot" })).toBeTruthy();

  // The server is done with it: the list says so, and the conversation is free.
  view.rerender(app());
  await waitFor(
    () => expect(view.getByRole("log").getAttribute("aria-busy")).toBe("false"),
    { timeout: 15_000 },
  );
  expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull();
}, 30_000);
