import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import type { AgentProfile } from "@/lib/agents/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import {
  askTimes,
  QUIET_RUN_MS,
  RUN_ENDING_RETRY_MS,
  UNANSWERED_RETRY_MS,
} from "@/lib/copilot/quiet-run";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import { settleReactWork } from "./settle-react-work";

/**
 * EVERY WAY A TURN ENDS IS SAID ONCE, UNDER THE TURN: the model declined, the run failed, the
 * person stopped it, or it was stopped somewhere else. Live, after going to another conversation and
 * back, and after a reload; for a built-in Bot and for a stock AG-UI agent alike.
 *
 * FOUND IN THE CHATGPT PARITY RUN ON STAGING, 2026-12-12 (DB52). A Bot worked through a plan for five
 * minutes, and ChatGPT refused its last model call. The server ended the run with a RUN_ERROR saying
 * so, and the browser stored it, but the conversation showed nothing: no reply, no notice, a plan at
 * "0 of 3 done", and an idle composer. The runtime's client fails a run after its RUN_ERROR, in the
 * same words (`@copilotkit/core`, `createThreadNotifications`), and the record each conversation
 * keeps of how its last run ended took that second failure for a broken replay and dropped the
 * RUN_ERROR. A conversation opened again read that record and had nothing to say. And a RUN_ERROR
 * from a run the page followed but had not started (the server carrying a turn on, a run joined on
 * coming back) was dropped as not this page's turn.
 *
 * The runtime is played at the HTTP boundary as it behaves: `/run` streams a run and records its
 * events, a join replays them and follows a run still going, and a run that ends in a RUN_ERROR then
 * fails its stream in the same words. Everything above that is the real provider, the real
 * ChannelChat and the real transcript. The notice is found by its role and name, and what kind of
 * ending it says by `data-ending`; never by its words.
 */

type ChannelCache = InfiniteData<ChannelPage>;
const NativeResponse = globalThis.Response;
const encoder = new TextEncoder();
const channel: AgentChannel = {
  id: "ending-channel",
  name: "Daily update",
  agentIds: ["ending-bot"],
  threadId: "ending-thread",
  active: true,
  lastMessageAt: "2026-12-12T09:00:00.000Z",
};
const other: AgentChannel = {
  ...channel,
  id: "other-channel",
  name: "Another conversation",
  threadId: "other-thread",
};

const PROFILE: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  id: "ending-bot",
  name: "Daily update",
  title: "Daily update",
  roleDescription: "Writes the daily update.",
  avatarSeed: "ending-bot",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
} as unknown as AgentProfile;

/**
 * The two kinds of Bot a person talks to. A built-in Bot's engine codes its RUN_ERROR, and the
 * server adds what kind of refusal it was. A stock AG-UI agent knows nothing of OpenBot: its
 * RUN_ERROR is AG-UI's own, a message and nothing else, as `@ag-ui/core` defines it.
 */
const BOTS = {
  "a built-in Bot": {
    profile: PROFILE,
    declined: {
      code: "OPENBOT_MODEL_REFUSED",
      metadata: { refusalKind: "declined", refusalCategory: "usage_policy" },
    },
    failed: { code: "OPENBOT_MODEL_FAILED" },
  },
  "a stock AG-UI agent": {
    profile: {
      ...PROFILE,
      builtIn: false,
      runsOnOpenBotModel: false,
      keyFromOpenBot: false,
      endpoint: "https://research-agent.example/ag-ui",
    } as AgentProfile,
    // The server sees the provider refuse the model call through its gateway, and says so.
    declined: { metadata: { refusalKind: "declined" } },
    failed: {},
  },
} as const;
type BotKind = keyof typeof BOTS;
let bot: BotKind = "a built-in Bot";

const DECLINED =
  "ChatGPT declined to answer this message. OpenBot tried again, and it declined again. Edit or remove your last message and try again, or start a new conversation.";
const FAILED = "The model's provider had a problem, so the Bot stopped.";
const ASK = "Please finish the task";
const SAID = "The Slack review is through the original window.";

/** How the next run ends. */
type Ending = "declined" | "failed" | "cancelled" | "waits";
let endings: Ending[] = [];
let runs: RunAgentInput[] = [];
/** Every event of every finished run in the thread: what a join replays. */
let recorded: unknown[] = [];
/** The thread's stored messages. */
let stored: Message[] = [];
/** How the server keeps each run's ending, by run id (getConversationRun, join tokens' lastRun). */
let outcomes = new Map<string, "succeeded" | "failed" | "cancelled">();
let lastRunId: string | null = null;
/** The run going now: its events so far, the joins following it, and how to end it. */
let live: {
  runId: string;
  events: unknown[];
  followers: Set<ReadableStreamDefaultController<Uint8Array>>;
  end: () => void;
} | null = null;
let stops: string[] = [];
let originalFetch: typeof fetch;

const frame = (event: unknown) =>
  encoder.encode(`data: ${JSON.stringify(event)}\n\n`);

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/**
 * What the Bot does before the run ends, as DB52's run did: says what it will do, sets a plan of
 * three steps, reads an app, and says how far it got. Every step is the server's own, its result in
 * the stream.
 */
function work(runId: string): unknown[] {
  const intro = `intro-${runId}`;
  const plan = `plan-${runId}`;
  const read = `read-${runId}`;
  const said = `said-${runId}`;
  const call = (id: string, name: string, args: unknown, result: string) => [
    {
      type: "TOOL_CALL_START",
      toolCallId: id,
      toolCallName: name,
      parentMessageId: intro,
    },
    { type: "TOOL_CALL_ARGS", toolCallId: id, delta: JSON.stringify(args) },
    { type: "TOOL_CALL_END", toolCallId: id },
    {
      type: "TOOL_CALL_RESULT",
      messageId: `${id}-result`,
      toolCallId: id,
      content: result,
      role: "tool",
    },
  ];
  return [
    { type: "TEXT_MESSAGE_START", messageId: intro, role: "assistant" },
    {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: intro,
      delta: "I'll finish the remaining review and update the draft.",
    },
    { type: "TEXT_MESSAGE_END", messageId: intro },
    ...call(
      plan,
      "update_plan",
      {
        steps: [
          { step: "Finish remaining source review", status: "in_progress" },
          { step: "Update the existing Notion draft", status: "pending" },
          { step: "Check the saved page", status: "pending" },
        ],
      },
      "Plan updated. Carry on.",
    ),
    ...call(
      read,
      "mcp__notion__notion-search",
      { query: "Daily update" },
      '{"results":[]}',
    ),
    { type: "TEXT_MESSAGE_START", messageId: said, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: said, delta: SAID },
    { type: "TEXT_MESSAGE_END", messageId: said },
    ...call(
      `${read}-2`,
      "mcp__notion__notion-fetch",
      { id: "page" },
      '{"title":"Daily update"}',
    ),
  ];
}

/** Whether the next run's end reaches no browser: the server ends it, and nothing of that arrives. */
let endUnheard = false;
/** Every join still open, closed after each test so none carries into the next. */
const openJoins = new Set<ReadableStreamDefaultController<Uint8Array>>();

/**
 * A run going in the thread: it works at once, and ends when the test lets it (`finish`), or when
 * it is stopped. `own` is the stream of the browser that asked for it; a run the server started by
 * itself (carrying a turn on after an approval) has none, and only joins hear it.
 */
function begin(
  runId: string,
  ending: Ending,
  own: ReadableStreamDefaultController<Uint8Array> | null,
): void {
  lastRunId = runId;
  const shapes = BOTS[bot];
  const going = {
    runId,
    events: [] as unknown[],
    followers: new Set<ReadableStreamDefaultController<Uint8Array>>(),
    end: () => {},
  };
  live = going;
  const emit = (event: unknown) => {
    going.events.push(event);
    own?.enqueue(frame(event));
    for (const follower of going.followers) follower.enqueue(frame(event));
  };
  emit({ type: "RUN_STARTED", threadId: channel.threadId, runId });
  for (const event of work(runId)) emit(event);
  const close = (last: unknown, failWith?: string) => {
    if (live !== going) return;
    // The run's end reaches the store; with `endUnheard`, no browser hears it (a socket that dropped).
    if (endUnheard) going.events.push(last);
    else emit(last);
    recorded = [...recorded, ...going.events];
    // This page load's agent heard the whole run, down its own stream or a join.
    delivered = recorded.length;
    live = null;
    // A socket that dropped stays open and says nothing more.
    if (!endUnheard) for (const follower of going.followers) follower.close();
    // The runtime's client fails a run after its RUN_ERROR, in the same words.
    if (failWith) own?.error(new Error(failWith));
    else own?.close();
  };
  going.end = () => {
    if (ending === "declined") {
      outcomes.set(runId, "failed");
      close(
        { type: "RUN_ERROR", message: DECLINED, ...shapes.declined },
        DECLINED,
      );
    } else if (ending === "failed") {
      outcomes.set(runId, "failed");
      close({ type: "RUN_ERROR", message: FAILED, ...shapes.failed }, FAILED);
    } else {
      // Stopped on the server: by the person here, or by anybody else.
      outcomes.set(runId, "cancelled");
      close({
        type: "RUN_FINISHED",
        threadId: channel.threadId,
        runId,
        outcome: { type: "cancelled" },
      });
    }
  };
}

/** A run the browser asked for. */
function run(input: RunAgentInput): Response {
  const ending = endings.shift();
  if (!ending) throw new Error("A run nobody planned for");
  stored = [
    ...stored,
    ...input.messages.filter(
      (message) =>
        message.role === "user" &&
        !stored.some((kept) => kept.id === message.id),
    ),
  ];
  return new NativeResponse(
    new ReadableStream<Uint8Array>({
      start(own) {
        begin(input.runId, ending, own);
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/**
 * How much of the thread this page load has already been sent, as the backend's event store keeps a
 * joined conversation's place: a join resumes from there and is sent only what came after
 * (`lastSeenEventId`, kept-agents.ts). A reload starts from nothing.
 */
let delivered = 0;
/**
 * Holds a join's answer back until it settles; null answers at once. On the real stack a fresh page's
 * join answered after the Stop button was already up, with the stored history on screen (NX-23).
 */
let joinHeld: Promise<void> | null = null;

/**
 * A join: what the page has not had of the thread's finished runs, then the run going now as it goes
 * on, or nothing more. A conversation opened again in the same page load is sent only what is new.
 */
function connect(): Response {
  const going = live;
  const missed = recorded.slice(delivered);
  delivered = recorded.length;
  if (!going) return sse(missed);
  return new NativeResponse(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of [...missed, ...going.events])
          controller.enqueue(frame(event));
        going.followers.add(controller);
        openJoins.add(controller);
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** Ends the run going now as planned. */
async function finish() {
  await waitFor(() => expect(live).not.toBeNull());
  live?.end();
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
      const request = () =>
        input instanceof Request ? input : new Request(url, init);
      const bots = answerBotsList(url, init, {
        visible: [BOTS[bot].profile],
      });
      if (bots) return bots;
      if (url.pathname === botGrantsPath("ending-bot"))
        return botGrantsResponse();
      if (url.pathname === botPath("ending-bot"))
        return NativeResponse.json({ bot: BOTS[bot].profile });
      if (url.pathname === botComponentsPath("ending-bot"))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: {
            "ending-bot": { description: "Fixture", capabilities: {} },
          },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect")) {
        const body = (await request().json()) as { threadId?: string };
        if (body.threadId === channel.threadId && joinHeld) await joinHeld;
        return body.threadId === channel.threadId ? connect() : sse([]);
      }
      if (url.pathname.endsWith("/run")) {
        const body = RunAgentInputSchema.parse(await request().json());
        runs.push(body);
        return run(body);
      }
      // A stop, as the runtime carries it out: the run ends RUN_FINISHED, outcome cancelled.
      const stop = url.pathname.match(/\/agent\/[^/]+\/stop\/([^/]+)$/);
      if (stop) {
        stops.push(decodeURIComponent(stop[1] ?? ""));
        live?.end();
        return NativeResponse.json({ stopped: true });
      }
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
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/join-tokens$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json(
          {
            joinToken: "jt",
            expiresAt: "2026-12-12T10:00:30.000Z",
            threadId: channel.threadId,
            runId: live?.runId ?? null,
            lastRun:
              lastRunId === null
                ? null
                : {
                    id: lastRunId,
                    outcome: outcomes.get(lastRunId) ?? null,
                    endedAt: outcomes.has(lastRunId)
                      ? "2026-12-12T09:42:59.000Z"
                      : null,
                  },
            realtime: { clientUrl: "ws://localhost/client", topic: "thread" },
          },
          { status: 201 },
        );
      const asked = url.pathname.match(
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/runs\/([^/]+)$/,
      );
      if (asked) {
        const runId = decodeURIComponent(asked[1] ?? "");
        const outcome = outcomes.get(runId);
        if (outcome)
          return NativeResponse.json({
            run: {
              id: runId,
              outcome,
              endedAt: "2026-12-12T09:42:59.000Z",
            },
          });
        return NativeResponse.json(
          {
            type: "https://open.bot/errors/conversation-run-not-found",
            title: "Run not found.",
            status: 404,
            detail: "Couldn't find that run in this conversation.",
            code: "CONVERSATION_RUN_NOT_FOUND",
          },
          {
            status: 404,
            headers: { "content-type": "application/problem+json" },
          },
        );
      }
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/refused-turns$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({ refusedTurns: [], nextCursor: null });
      const thread = url.pathname.match(/\/threads\/([^/]+)\/messages$/);
      if (thread)
        return NativeResponse.json({
          messages:
            decodeURIComponent(thread[1] ?? "") === channel.threadId
              ? stored
              : [],
        });
      // What else the screens ask is not this test's business.
      return NativeResponse.json(
        { type: "about:blank", title: "Not found", status: 404 },
        {
          status: 404,
          headers: { "content-type": "application/problem+json" },
        },
      );
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
/** Everything a test left: the screen, the runs and joins still open, and the server's thread. */
async function fresh() {
  cleanup();
  live?.end();
  for (const join of openJoins) {
    try {
      join.close();
    } catch {
      // Closed already.
    }
  }
  openJoins.clear();
  await settleReactWork();
  queryClient.clear();
  localStorage.clear();
  endings = [];
  runs = [];
  recorded = [];
  stored = [];
  outcomes = new Map();
  lastRunId = null;
  live = null;
  delivered = 0;
  joinHeld = null;
  endUnheard = false;
  stops = [];
}
afterEach(async () => {
  await fresh();
  bot = "a built-in Bot";
});
const askedAgain = { ...askTimes };
beforeAll(() => {
  askTimes.retryMs = (UNANSWERED_RETRY_MS * 200) / QUIET_RUN_MS;
  askTimes.endingRetryMs = (RUN_ENDING_RETRY_MS * 200) / QUIET_RUN_MS;
});
afterAll(async () => {
  await settleReactWork();
  Object.assign(askTimes, askedAgain);
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function conversation(selected: AgentChannel) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat
          channel={selected}
          key={selected.id}
          runtimeAgentId="ending-bot"
        />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}
/** A page load: a fresh provider, so nothing carries over but the server. */
function open(selected = channel) {
  delivered = 0;
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [
      {
        channels: [channel, other].map((row) => ({
          ...row,
          summary: null,
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-12-12T09:00:00.000Z",
          pinned: false,
          lastReadAt: null,
        })),
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  return render(conversation(selected));
}
async function send(view: ReturnType<typeof open>, text: string) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, text);
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findAllByText(SAID, {}, { timeout: 5000 });
  return user;
}

/** The notice under the last turn, once the turn is over: exactly one, and what it says by kind. */
async function endedOnce(view: ReturnType<typeof open>) {
  await waitFor(
    () =>
      expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
    { timeout: 20_000 },
  );
  const notice = await view.findByRole(
    "group",
    { name: "How the turn ended" },
    { timeout: 10_000 },
  );
  // Given anything still on its way time to land, it is still the only one.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(
    view.getAllByRole("group", { name: "How the turn ended" }),
  ).toHaveLength(1);
  expect(view.getAllByTestId("transcript-stopped")).toHaveLength(1);
  return view.getByRole("group", { name: "How the turn ended" }) ?? notice;
}

/** What kind of ending the notice says, and that a refusal or failure is said as one. */
function says(notice: HTMLElement, ending: string, role: "alert" | "status") {
  expect(notice.getAttribute("data-ending")).toBe(ending);
  expect(within(notice).getAllByRole(role)).toHaveLength(1);
}

const PATHS = ["live", "after leaving and coming back", "after a reload"];
type Path = (typeof PATHS)[number];

/** Away and back, or a reload, once the turn has ended. Live is as it is. */
async function by(path: Path, view: ReturnType<typeof open>) {
  if (path === "live") return view;
  if (path === "after a reload") {
    view.unmount();
    return open();
  }
  view.rerender(conversation(other));
  await view.findByRole("textbox", { name: "Message" });
  view.rerender(conversation(channel));
  return view;
}

for (const kind of Object.keys(BOTS) as BotKind[])
  for (const path of PATHS) {
    test(`with ${kind}, a turn the model declined says so once, ${path}, never as interrupted`, async () => {
      bot = kind;
      endings = ["declined"];
      const live = open();
      await send(live, ASK);
      await finish();
      const view = await by(path, live);
      await view.findAllByText(ASK);
      says(await endedOnce(view), "declined", "alert");
    }, 30_000);

    test(`with ${kind}, a turn whose run failed says so once, ${path}`, async () => {
      bot = kind;
      endings = ["failed"];
      const live = open();
      await send(live, ASK);
      await finish();
      const view = await by(path, live);
      await view.findAllByText(ASK);
      says(await endedOnce(view), "failed", "alert");
    }, 30_000);

    test(`with ${kind}, a turn stopped on the server says so once, ${path}`, async () => {
      bot = kind;
      endings = ["cancelled"];
      const live = open();
      await send(live, ASK);
      await finish();
      const view = await by(path, live);
      await view.findAllByText(ASK);
      says(await endedOnce(view), "stopped", "status");
    }, 30_000);

    test(`with ${kind}, a turn the person stopped says so once, ${path}`, async () => {
      bot = kind;
      endings = ["waits"];
      const live = open();
      const user = await send(live, ASK);
      await user.click(
        await live.findByRole("button", { name: "Stop the Bot" }),
      );
      const view = await by(path, live);
      await view.findAllByText(ASK);
      says(await endedOnce(view), "stopped", "status");
    }, 30_000);
  }

/*
 * DB52's own path: the person leaves while the Bot works, and the run ends in a refusal while they
 * are away. Back in the conversation, the turn says how it ended.
 */
for (const kind of Object.keys(BOTS) as BotKind[])
  test(`with ${kind}, a turn declined while the person was in another conversation says so once they are back`, async () => {
    bot = kind;
    endings = ["declined"];
    const view = open();
    await send(view, ASK);
    view.rerender(conversation(other));
    await view.findByRole("textbox", { name: "Message" });
    await finish();
    await new Promise((resolve) => setTimeout(resolve, 200));
    view.rerender(conversation(channel));
    await view.findAllByText(ASK);
    says(await endedOnce(view), "declined", "alert");
  }, 30_000);

/*
 * And back while the Bot is still working: the run is followed here through a join, which this page
 * did not start, and its refusal is said once it comes.
 */
for (const kind of Object.keys(BOTS) as BotKind[])
  test(`with ${kind}, a turn followed after coming back mid-run says how it ended once`, async () => {
    bot = kind;
    endings = ["declined"];
    const view = open();
    await send(view, ASK);
    view.rerender(conversation(other));
    await view.findByRole("textbox", { name: "Message" });
    view.rerender(conversation(channel));
    await view.findAllByText(SAID, {}, { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await finish();
    says(await endedOnce(view), "declined", "alert");
  }, 30_000);

/*
 * DB51's path, and any run the server starts by itself: after the person allowed a step, the server
 * carried the turn on in a run of its own, which the page follows by joining the thread. ChatGPT
 * refused that run. The page heard the RUN_ERROR and dropped it as not its own turn's, and said "The
 * Bot was interrupted" in its place. It is said in the run's own words, once.
 */
for (const kind of Object.keys(BOTS) as BotKind[])
  test(`with ${kind}, a run the server carried the turn on in says how it ended once`, async () => {
    bot = kind;
    stored = [{ id: "asked", role: "user", content: ASK }];
    const view = open();
    await view.findAllByText(ASK);
    const carrying = {
      ...channel,
      work: [
        {
          kind: "turn",
          key: "turn-carried",
          botId: "ending-bot",
          botName: "Daily update",
          since: "2026-12-12T09:13:00.000Z",
        },
      ],
      // A kind of work this app's types don't list: the server lists `turn` for an app that asks.
    } as unknown as AgentChannel;
    begin("carried-run", "declined", null);
    view.rerender(conversation(carrying));
    await view.findAllByText(SAID, {}, { timeout: 10_000 });
    await finish();
    // The server lets the turn go once its run has ended.
    view.rerender(conversation(channel));
    says(await endedOnce(view), "declined", "alert");
  }, 40_000);

/*
 * STOP, AS THE CHATGPT PARITY RUN PRESSED IT AT ITS TIME CAP (staging, 2026-12-12). NX-14 stopped
 * the page's own turn and was told nothing; NX-23 stopped a run the page was following, whose end
 * never reached it, and was told "The Bot stopped before it finished" with Continue: the server keeps
 * a stopped run as `cancelled`, and the page read that as a run cut off. Both are a stop, said once,
 * quietly. The first is the "person stopped" cases above; this is the second.
 */
for (const kind of Object.keys(BOTS) as BotKind[])
  test(`with ${kind}, Stop on a run followed after coming back, whose end never arrives, says it was stopped once`, async () => {
    const { quietRunPeriod } = await import("@/lib/copilot/quiet-run");
    const period = quietRunPeriod.ms;
    quietRunPeriod.ms = 200;
    try {
      bot = kind;
      endings = ["waits"];
      const view = open();
      await send(view, ASK);
      view.rerender(conversation(other));
      await view.findByRole("textbox", { name: "Message" });
      view.rerender(conversation(channel));
      await view.findAllByText(SAID, {}, { timeout: 5000 });
      // The server stops the run, and its socket to this page says nothing more.
      endUnheard = true;
      const user = userEvent.setup({ document: view.container.ownerDocument });
      await user.click(
        await view.findByRole("button", { name: "Stop the Bot" }),
      );
      live?.end();
      says(await endedOnce(view), "stopped", "status");
      expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
      // The turn the first chat sent goes on away from it until its own quiet watch ends it.
      const { turnsGoingAway } = await import(
        "@/lib/channels/turns-finished-away"
      );
      await waitFor(() => expect(turnsGoingAway(channel.id)).toBe(0), {
        timeout: 20_000,
      });
    } finally {
      quietRunPeriod.ms = period;
    }
  }, 40_000);

/*
 * STOP PRESSED BEFORE A RELOADED PAGE'S JOIN HAS ANSWERED. Found on the real stack in Chromium
 * (NX-23): after a reload, the Stop button was up while the join was still on its way and the stored
 * history stood in for the agent's messages, which were empty. Stop read the turn it stopped from the
 * agent, found none, and the stop was never said. The page's own trace showed it: the ask on screen,
 * none in the agent, at the moment Stop was pressed.
 */
for (const kind of Object.keys(BOTS) as BotKind[])
  test(`with ${kind}, Stop pressed after a reload, before the join has answered, says it was stopped once`, async () => {
    const { quietRunPeriod } = await import("@/lib/copilot/quiet-run");
    const { turnsGoingAway } = await import(
      "@/lib/channels/turns-finished-away"
    );
    const period = quietRunPeriod.ms;
    quietRunPeriod.ms = 200;
    try {
      bot = kind;
      endings = ["waits"];
      const first = open();
      await send(first, ASK);
      first.unmount();
      let answerJoin = () => {};
      joinHeld = new Promise((resolve) => {
        answerJoin = resolve;
      });
      // The server says the conversation's turn is going, as it does for a turn still running.
      const going = {
        ...channel,
        work: [
          {
            kind: "turn",
            key: "turn-going",
            botId: "ending-bot",
            botName: "Daily update",
            since: "2026-12-12T09:13:00.000Z",
          },
        ],
      } as unknown as AgentChannel;
      const view = open(going);
      // The stored history is up and Stop is offered; the join has not answered.
      await view.findAllByText(ASK, {}, { timeout: 5000 });
      endUnheard = true;
      const user = userEvent.setup({ document: view.container.ownerDocument });
      await user.click(
        await view.findByRole(
          "button",
          { name: "Stop the Bot" },
          { timeout: 10_000 },
        ),
      );
      answerJoin();
      live?.end();
      // The server lets the turn go once its run has ended.
      view.rerender(conversation(channel));
      says(await endedOnce(view), "stopped", "status");
      expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
      await waitFor(() => expect(turnsGoingAway(channel.id)).toBe(0), {
        timeout: 20_000,
      });
    } finally {
      quietRunPeriod.ms = period;
    }
  }, 40_000);

/** What a notice is, as a person and assistive technology meet it: its role, name, kind and words. */
function described(notice: HTMLElement) {
  return {
    role: notice.getAttribute("role"),
    name: notice.getAttribute("aria-label"),
    ending: notice.getAttribute("data-ending"),
    says: within(notice).queryAllByRole("status").length,
    alerts: within(notice).queryAllByRole("alert").length,
    sentence: notice.textContent,
    carryOn: within(notice).queryAllByRole("button", { name: "Continue" })
      .length,
  };
}

/*
 * NX-14 AND NX-23 SAY THE SAME THING. Stop on the page's own live turn, and Stop on a run the page
 * follows whose end never reaches it, end the same way: one notice, the same quiet stop, never
 * nothing for one and a cut-off for the other.
 */
for (const kind of Object.keys(BOTS) as BotKind[])
  test(`with ${kind}, Stop on a live turn and Stop on a followed run say the same single notice`, async () => {
    const { quietRunPeriod } = await import("@/lib/copilot/quiet-run");
    const { turnsGoingAway } = await import(
      "@/lib/channels/turns-finished-away"
    );
    const period = quietRunPeriod.ms;
    quietRunPeriod.ms = 200;
    try {
      bot = kind;

      // NX-14: the page's own turn, stopped live.
      endings = ["waits"];
      const live14 = open();
      const user = await send(live14, ASK);
      await user.click(
        await live14.findByRole("button", { name: "Stop the Bot" }),
      );
      const nx14 = described(await endedOnce(live14));
      await waitFor(() => expect(turnsGoingAway(channel.id)).toBe(0), {
        timeout: 20_000,
      });
      await fresh();

      // NX-23: a run followed after coming back, stopped, its end never arriving.
      endings = ["waits"];
      const view = open();
      await send(view, ASK);
      view.rerender(conversation(other));
      await view.findByRole("textbox", { name: "Message" });
      view.rerender(conversation(channel));
      await view.findAllByText(SAID, {}, { timeout: 5000 });
      endUnheard = true;
      const clicker = userEvent.setup({
        document: view.container.ownerDocument,
      });
      await clicker.click(
        await view.findByRole("button", { name: "Stop the Bot" }),
      );
      live?.end();
      const nx23 = described(await endedOnce(view));
      await waitFor(() => expect(turnsGoingAway(channel.id)).toBe(0), {
        timeout: 20_000,
      });

      expect(nx14).toEqual({
        role: "group",
        name: "How the turn ended",
        ending: "stopped",
        says: 1,
        alerts: 0,
        sentence: nx14.sentence,
        carryOn: 0,
      });
      expect(nx23).toEqual(nx14);
    } finally {
      quietRunPeriod.ms = period;
    }
  }, 60_000);

test("the next turn takes the last one's notice away", async () => {
  endings = ["declined", "waits"];
  const view = open();
  await send(view, ASK);
  await finish();
  await endedOnce(view);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    "Try once more",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() =>
    expect(
      view.queryByRole("group", { name: "How the turn ended" }),
    ).toBeNull(),
  );
  expect(runs).toHaveLength(2);
}, 30_000);
