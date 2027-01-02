import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { AbstractAgent, CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { desktopKeys } from "@/lib/desktop/queries";
import { noteAnswer, noteNoAnswer } from "@/lib/desktop/reachability";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import {
  approvalInboxResponse,
  approvalWriteResponse,
  questionResponsePath,
} from "./approvals-api";
import {
  ASKED_TEXT,
  ASKING_TEXT,
  askPersonReplayEnd,
  askPersonReplayStart,
  askPersonStored,
} from "./ask-person-replay.fixture";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import { openWorkedFor } from "./open-folds";
import {
  ANSWER_TEXT,
  ANSWERED_EARLY,
  lookupsReplayEnd,
  lookupsReplayStart,
  lookupsStored,
} from "./parallel-lookups.fixture";
import { isPhoenixFrame } from "./phoenix-frame";

/*
 * Opening a conversation shows what it already holds without waiting for the join's replay.
 *
 * The same harness as channel-join-replay.test.tsx: the real provider and ChannelChat, joining a
 * stand-in Intelligence gateway over the Phoenix protocol. Here the gateway is slow, taking 600 ms
 * to send its events, while the stored history answers in 50 ms, and the screen is looked at while
 * the replay is still on its way.
 */

const REPLAY_MS = 600;
const HISTORY_MS = 50;

type ChannelCache = InfiniteData<ChannelPage>;
type Frame = [string | null, string | null, string, string, unknown];
const NativeResponse = globalThis.Response;
const NativeWebSocket = globalThis.WebSocket;
const channel: AgentChannel = {
  id: "join-replay-channel",
  name: "Join replay",
  agentIds: ["join-bot"],
  threadId: "join-replay-thread",
  active: true,
  lastMessageAt: "2026-11-08T00:00:01.000Z",
};
const TOPIC = `thread:${channel.threadId}`;
/** Where a turn sent here is joined, its run's id after it. */
const RUN_TOPIC = `run:${channel.threadId}:`;
/** How long a turn sent here runs before it ends. */
const TURN_MS = 500;

/**
 * What the gateway does once the browser has joined the thread: send, wait, and say it is idle.
 * Told which join this is, counting from 1 in each test.
 */
type Script = (
  send: (event: string, payload: unknown) => void,
  join: number,
) => Promise<void>;

let originalFetch: typeof fetch;
let gateway: ReturnType<typeof Bun.serve>;
let script: Script = async () => {};
let joins = 0;
/**
 * The store's answer to a read of the history. `read` is which read of the test this is, counted as
 * it is asked: an answer that depends on it reads it here, never `historyReads` after a delay, by
 * when a read asked after this one has counted itself too.
 */
let history: (read: number) => Response | Promise<Response>;
/** How many times the stored history was read in the current test. */
let historyReads = 0;
/** Whether the gateway has sent `replay_complete` in the current test. */
let replayEnded = false;
/**
 * Which test is running, counted up as each one ends. A gateway script still going from an earlier
 * test (a replay slower than that test) must not say the current test's replay is over, or a wait
 * on `replayEnded` ends before the current replay has been sent.
 */
let testRun = 0;

/** The gateway has sent `replay_complete`, if the test that joined is still the one running. */
function endReplay(run: number) {
  if (run === testRun) replayEnded = true;
}
/** The questions waiting on the person, as the inbox answers them in the current test. */
let inboxQuestions: unknown[] = [];
/** How many answers to a question were sent in the current test. */
let answersSent = 0;

/** The gateway's replay of `events`, each with the durable id the gateway stamps on it. */
function sending(
  send: (event: string, payload: unknown) => void,
  events: unknown[],
  from = 0,
) {
  for (const [index, event] of events.entries()) {
    send("ag_ui_event", {
      ...(event as Record<string, unknown>),
      metadata: { cpki_event_id: `event-${from + index}` },
    });
  }
}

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
        const [joinRef, ref, topic, event] = JSON.parse(
          String(message),
        ) as Frame;
        const send = (name: string, payload: unknown) => {
          if (socket.readyState === 1)
            socket.send(JSON.stringify([joinRef, null, TOPIC, name, payload]));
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
        if (event === "phx_join" && topic === TOPIC) {
          joins += 1;
          void script(send, joins);
        }
        // A turn sent here: its run starts and, a moment later, ends with nothing said.
        if (event === "phx_join" && topic.startsWith(RUN_TOPIC)) {
          const runId = topic.slice(RUN_TOPIC.length);
          const said = (type: string) =>
            socket.readyState === 1 &&
            socket.send(
              JSON.stringify([
                joinRef,
                null,
                topic,
                "ag_ui_event",
                { type, threadId: channel.threadId, runId },
              ]),
            );
          said("RUN_STARTED");
          setTimeout(() => said("RUN_FINISHED"), TURN_MS);
        }
      },
    },
  });
  GlobalRegistrator.register({ url: "http://localhost/" });
  // Phoenix opens a real socket to the stand-in gateway.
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
      if (url.pathname === botGrantsPath("join-bot"))
        return botGrantsResponse();
      if (url.pathname === botPath("join-bot"))
        return NativeResponse.json({
          bot: { id: "join-bot", visibility: "public", canManage: true },
        });
      if (url.pathname === botComponentsPath("join-bot"))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      {
        const inbox = {
          enabled: true,
          requests: [],
          rules: [],
          teamRules: [],
          questions: inboxQuestions,
        };
        if (url.pathname === questionResponsePath("apple-question"))
          answersSent += 1;
        const written = approvalWriteResponse(url.pathname, init, inbox);
        if (written) return written;
        const approvals = approvalInboxResponse(url.pathname, inbox);
        if (approvals) return approvals;
      }
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { "join-bot": { description: "Fixture", capabilities: {} } },
          mode: "intelligence",
          intelligence: { wsUrl: `ws://127.0.0.1:${gateway.port}/client` },
          telemetryDisabled: true,
        });
      // Whether the conversation still has a run going is asked with the API's run status.
      const runStatusAsked =
        init?.method === "GET" &&
        /\/conversations\/[^/]+\/run-status$/.test(url.pathname);
      if (runStatusAsked) return NativeResponse.json({ runId: null });
      if (url.pathname.endsWith("/agent/join-bot/run")) {
        const { runId } = JSON.parse(String(init?.body)) as { runId: string };
        return NativeResponse.json({
          threadId: channel.threadId,
          runId,
          joinToken: "run-token",
          realtime: {
            clientUrl: `ws://127.0.0.1:${gateway.port}/client`,
            topic: `${RUN_TOPIC}${runId}`,
          },
        });
      }
      if (url.pathname.endsWith("/agent/join-bot/connect"))
        return NativeResponse.json({
          threadId: channel.threadId,
          runId: null,
          joinToken: "join-token",
          realtime: {
            clientUrl: `ws://127.0.0.1:${gateway.port}/client`,
            topic: TOPIC,
          },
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
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname)) {
        historyReads += 1;
        return history(historyReads);
      }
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
  testRun += 1;
  cleanup();
  queryClient.clear();
  historyReads = 0;
  replayEnded = false;
  joins = 0;
  inboxQuestions = [];
  answersSent = 0;
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
  gateway.stop(true);
});

/**
 * The roster, holding this conversation, busy when the Bot is working in it, with `lastMessage` as
 * the Bot's last line in it. With none, the roster has no line of the Bot's to read the history for.
 */
function roster(
  busy = false,
  lastMessage: string | null = "Planning the cycle",
) {
  const summary: ChannelSummary = {
    ...channel,
    summary: null,
    lastMessage,
    lastMessageAgentId: lastMessage === null ? null : "join-bot",
    lastMessageAt: "2026-11-08T00:00:01.000Z",
    createdAt: "2026-11-08T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    ...(busy ? { busy: true } : {}),
  };
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [{ channels: [summary], nextCursor: null }],
    pageParams: [""],
  });
}

function opened() {
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat channel={channel} runtimeAgentId="join-bot" />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/** How many times `text` is on screen. */
function shown(container: HTMLElement, text: string): number {
  return (container.textContent ?? "").split(text).length - 1;
}

const sleep = (milliseconds: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));

/**
 * The gateway sends `events` after its slow start (`REPLAY_MS` unless said), says the replay is over,
 * and then that it is idle.
 */
function replaying(events: unknown[], startMs = REPLAY_MS): Script {
  return async (send) => {
    const run = testRun;
    await new Promise((resolve) => setTimeout(resolve, startMs));
    sending(send, events);
    send("replay_complete", { latestEventId: `event-${events.length - 1}` });
    endReplay(run);
    send("stream_idle", { latestEventId: `event-${events.length - 1}` });
  };
}

/** The store answers with `messages`, 50 ms after it is asked. */
function storing(messages: () => unknown[]) {
  history = async () => {
    await new Promise((resolve) => setTimeout(resolve, HISTORY_MS));
    return NativeResponse.json({ messages: messages() });
  };
}

const PLAIN_USER = "How is the cycle going?";
const PLAIN_REPLY = "The cycle is on track and nothing is blocked.";
const PLAIN_MESSAGE = "plain-reply-message";

function plainStored(reply = PLAIN_REPLY): unknown[] {
  return [
    { id: "plain-user", role: "user", content: PLAIN_USER },
    { id: PLAIN_MESSAGE, role: "assistant", content: reply },
  ];
}

function plainReplay(reply = PLAIN_REPLY): unknown[] {
  const event = (fields: Record<string, unknown>) => ({
    ...fields,
    threadId: channel.threadId,
    runId: "plain-run",
  });
  return [
    event({ type: "RUN_STARTED" }),
    event({
      type: "TEXT_MESSAGE_START",
      messageId: PLAIN_MESSAGE,
      role: "assistant",
    }),
    event({
      type: "TEXT_MESSAGE_CONTENT",
      messageId: PLAIN_MESSAGE,
      delta: reply,
    }),
    event({ type: "TEXT_MESSAGE_END", messageId: PLAIN_MESSAGE }),
    event({ type: "RUN_FINISHED" }),
  ];
}

const ASK_USER =
  "Ask me with your question tool which colour of apple I prefer, red or green, then wait for my answer.";
const LOOKUPS_USER =
  "Read the current cycle and its planning pages, match them up and rank the triage list.";

const turns = [
  {
    name: "a plain reply",
    user: PLAIN_USER,
    replies: [PLAIN_REPLY],
    stored: plainStored,
    replay: plainReplay,
  },
  {
    name: "a question put to the person",
    user: ASK_USER,
    replies: [ASKING_TEXT, ASKED_TEXT],
    stored: () => askPersonStored("asked"),
    replay: () => [
      ...askPersonReplayStart(channel.threadId),
      ...askPersonReplayEnd(channel.threadId),
    ],
  },
  {
    name: "twenty parallel lookups",
    user: LOOKUPS_USER,
    replies: [ANSWER_TEXT],
    stored: () => lookupsStored("asked"),
    replay: () => [
      ...lookupsReplayStart(channel.threadId),
      ...lookupsReplayEnd(channel.threadId),
    ],
  },
];

test("the stored messages are on screen before the replay ends", async () => {
  const turn = turns[0];
  if (!turn) throw new Error("No turn");
  script = replaying(turn.replay());
  storing(turn.stored);
  roster();

  const view = opened();
  await sleep(200);

  expect(replayEnded).toBe(false);
  expect(shown(view.container, turn.user)).toBe(1);
  for (const reply of turn.replies)
    expect(shown(view.container, reply)).toBe(1);
  expect(historyReads).toBeGreaterThan(0);
});

for (const turn of turns) {
  test(`nothing shows twice once the replay ends: ${turn.name}`, async () => {
    script = replaying(turn.replay());
    storing(turn.stored);
    roster();

    const view = opened();
    await waitFor(() => expect(replayEnded).toBe(true), { timeout: 4000 });
    await sleep(500);

    expect(shown(view.container, turn.user)).toBe(1);
    // What the Bot said on the way folds with its steps once the turn is over; opened, each line is
    // there once, as the answer is.
    await act(async () => openWorkedFor(view.container));
    for (const reply of turn.replies)
      expect(shown(view.container, reply)).toBe(1);
    expect(historyReads).toBeGreaterThan(0);
  }, 10_000);
}

/*
 * The roster's last line is the Bot's reply that opening brings, so nothing is left to read for it.
 * Looked at once the retries a read for that line takes (0, 750 and 1500 ms) would all be over.
 */
test("opening reads the history once", async () => {
  script = replaying(plainReplay());
  storing(plainStored);
  roster(false, PLAIN_REPLY);

  const view = opened();
  await waitFor(() => expect(replayEnded).toBe(true), { timeout: 4000 });
  await sleep(3000);

  expect(shown(view.container, PLAIN_USER)).toBe(1);
  expect(shown(view.container, PLAIN_REPLY)).toBe(1);
  expect(historyReads).toBe(1);
}, 10_000);

/*
 * The roster keeps a reply as plain text on one line, so a reply with Markdown and paragraphs is
 * still the line opening brings, and nothing is left to read for it.
 */
test("opening reads the history once when the reply has Markdown and paragraphs", async () => {
  const reply = "Here is **the plan**:\n\n- one\n- two";
  script = replaying(plainReplay(reply));
  storing(() => plainStored(reply));
  roster(false, "Here is the plan: one two");

  opened();
  await waitFor(() => expect(replayEnded).toBe(true), { timeout: 4000 });
  await sleep(3000);

  expect(historyReads).toBe(1);
}, 10_000);

/*
 * A LONG CONVERSATION OPENS WITH ITS HISTORY, ASKED FOR ONCE. Seen on OpenBot Cloud: the store
 * builds a long conversation's whole history for every read, which takes seconds, and the gateway's
 * replay of it is slower than the join's deadline. Every read of it was cut off at 1.5 seconds and
 * asked again, five times on one opening, so the conversation opened empty with "Couldn't load
 * earlier messages", and the store built that history five times over for nothing.
 */
test("a long conversation whose history takes seconds to read opens with it, reading it once", async () => {
  const turns = 150;
  const stored = Array.from({ length: turns }, (_, index) => [
    { id: `long-user-${index}`, role: "user", content: `Question ${index}` },
    {
      id: `long-reply-${index}`,
      role: "assistant",
      content: `Answer number ${index} to the question.`,
    },
  ]).flat();
  const last = `Answer number ${turns - 1} to the question.`;
  // Slower than the join's deadline, as a long thread's replay is.
  script = replaying(plainReplay(), 6_000);
  history = async () => {
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    return NativeResponse.json({ messages: stored });
  };
  roster(false, last);

  const view = opened();
  await waitFor(() => expect(shown(view.container, last)).toBe(1), {
    timeout: 8_000,
  });
  // Past every try a failed read would have taken, and the replay's late arrival.
  await sleep(2_500);

  expect(shown(view.container, last)).toBe(1);
  expect(shown(view.container, `Question ${turns - 1}`)).toBe(1);
  expect(view.container.textContent).not.toContain(
    "Couldn't load earlier messages",
  );
  expect(historyReads).toBe(1);
}, 20_000);

test("a turn still running streams in live", async () => {
  const LIVE_TEXT = "Matching the lookups against the cycle now";
  const start = lookupsReplayStart(channel.threadId);
  script = async (send) => {
    const run = testRun;
    await new Promise((resolve) => setTimeout(resolve, REPLAY_MS));
    sending(send, start);
    send("replay_complete", { latestEventId: `event-${start.length - 1}` });
    endReplay(run);
    // The run is still going: its next words come live, and the thread never says it is idle.
    const live = (fields: Record<string, unknown>) => ({
      ...fields,
      threadId: channel.threadId,
      runId: (start[0] as { runId: string }).runId,
    });
    sending(
      send,
      [
        live({
          type: "TEXT_MESSAGE_START",
          messageId: "live-message",
          role: "assistant",
        }),
        live({
          type: "TEXT_MESSAGE_CONTENT",
          messageId: "live-message",
          delta: LIVE_TEXT,
        }),
      ],
      start.length,
    );
  };
  storing(() => lookupsStored("asked", ANSWERED_EARLY));
  roster(true);

  const view = opened();
  await view.findByText(LIVE_TEXT, undefined, { timeout: 4000 });

  expect(view.container.querySelector('[aria-busy="true"]')).not.toBeNull();
  expect(view.getByRole("button", { name: "Stop the Bot" })).not.toBeNull();
  expect(shown(view.container, LIVE_TEXT)).toBe(1);
}, 10_000);

test("a turn that ended just before opening is kept", async () => {
  const turn = turns[1];
  if (!turn) throw new Error("No turn");
  // The first read comes before the Bot's last reply is stored; the replay and later reads have it.
  let reads = 0;
  storing(() => {
    reads += 1;
    const whole = turn.stored();
    return reads === 1 ? whole.slice(0, -1) : whole;
  });
  script = replaying(turn.replay());
  roster();

  const view = opened();
  await waitFor(() => expect(replayEnded).toBe(true), { timeout: 4000 });
  await sleep(500);

  expect(shown(view.container, ASKED_TEXT)).toBe(1);
  // Said on the way to the question, it folds with the turn's steps; opened, it is there once.
  await act(async () => openWorkedFor(view.container));
  expect(shown(view.container, ASKING_TEXT)).toBe(1);
  expect(historyReads).toBeGreaterThan(0);
}, 10_000);

test("a stored history that can't be read says so as today", async () => {
  script = replaying([]);
  history = async () => {
    await new Promise((resolve) => setTimeout(resolve, HISTORY_MS));
    return NativeResponse.json({ error: "unavailable" }, { status: 503 });
  };
  roster();

  const view = opened();
  await sleep(200);
  expect(shown(view.container, PLAIN_USER)).toBe(0);
  expect(view.queryByText(/Couldn't load earlier messages\./)).toBeNull();

  // Said once the read on opening and the retries after it have run out of time.
  await view.findByText(/Couldn't load earlier messages\./, undefined, {
    timeout: 20_000,
  });
  expect(shown(view.container, PLAIN_USER)).toBe(0);
  expect(historyReads).toBeGreaterThan(1);
}, 30_000);

/*
 * The stored copy is drawn while the join replays onto an agent it emptied, and the replay appends
 * its text to anything set on the agent meanwhile. So nothing drawn then may change the agent: the
 * question the Bot is waiting on can't be answered until the join is over, and then it can.
 */
test("nothing in the early history can be pressed while the replay runs", async () => {
  const turn = turns[1];
  if (!turn) throw new Error("No turn");
  inboxQuestions = [
    {
      id: "apple-question",
      botId: "join-bot",
      threadId: channel.threadId,
      channelId: channel.id,
      question: "Which colour of apple do you prefer, red or green?",
      parts: [
        {
          header: "Apple colour",
          question: "Which colour of apple do you prefer?",
          options: ["Red", "Green"],
        },
      ],
    },
  ];
  script = replaying(turn.replay());
  storing(turn.stored);
  roster();

  /*
   * Every `setMessages` this app makes on an agent, and whether the replay was over when it did:
   * the SDK's own (emptying the agent as the join starts, copying what the join brings) are left
   * out, as they are the replay itself. Told apart by the call's immediate caller. Every agent
   * class the SDK has takes `setMessages` from `AbstractAgent`.
   */
  const setByApp: { replayOver: boolean }[] = [];
  const agents = AbstractAgent.prototype;
  const original = agents.setMessages;
  agents.setMessages = function (this: AbstractAgent, messages) {
    const caller = new Error().stack?.split("\n")[2] ?? "";
    if (caller.includes("/app/src/"))
      setByApp.push({ replayOver: replayEnded });
    return original.call(this, messages);
  };

  try {
    const view = opened();
    await sleep(200);

    // The stored copy is on screen, the replay is not over, and the question can't be answered.
    expect(replayEnded).toBe(false);
    expect(shown(view.container, ASKED_TEXT)).toBe(1);
    const send = await view.findByRole("button", { name: "Send answer" });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    // Nor dismissed: dismissing moves the Bot on, and re-reads what the stored copy is drawn from.
    const dismiss = view.getByRole("button", { name: "Dismiss question" });
    expect((dismiss as HTMLButtonElement).disabled).toBe(true);

    // Pressed anyway, and sent by its form: neither reaches the server or the agent.
    fireEvent.click(view.getByRole("radio", { name: /Red/ }));
    fireEvent.click(send);
    const form = send.closest("form");
    if (!form) throw new Error("No form");
    fireEvent.submit(form);
    await sleep(100);
    expect(answersSent).toBe(0);

    await waitFor(() => expect(replayEnded).toBe(true), { timeout: 4000 });
    await waitFor(
      () =>
        expect(
          (
            view.getByRole("button", {
              name: "Send answer",
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(false),
      { timeout: 4000 },
    );
    expect(
      (
        view.getByRole("button", {
          name: "Dismiss question",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(answersSent).toBe(0);
    expect(setByApp.filter((call) => !call.replayOver)).toEqual([]);
  } finally {
    agents.setMessages = original;
  }
}, 10_000);

/*
 * One guard stops every renderer from acting on the stored copy: a press on anything in its rows,
 * by pointer, key or form, is held back while the join replays, whatever a surface would do with it
 * (an A2UI button runs the agent). The rows stay readable: nothing is inert, so a screen reader still
 * reads the history and its text can be selected. It ends with the replay.
 */
test("the stored copy can't be acted on at all while the replay runs", async () => {
  const turn = turns[0];
  if (!turn) throw new Error("No turn");
  script = replaying(turn.replay());
  storing(turn.stored);
  roster();

  const view = opened();
  await sleep(200);

  expect(replayEnded).toBe(false);
  const reply = view.getByText(PLAIN_REPLY);
  expect(reply.closest("[inert]")).toBeNull();
  const row = reply.closest("[data-message-id]");
  if (!row) throw new Error("No message row");

  /*
   * A control as a renderer would draw one, with its own listener: the press must not reach it, and
   * a button's default (submitting its form) must not happen either.
   */
  const control = document.createElement("button");
  row.append(control);
  let pressed = 0;
  control.addEventListener("click", () => {
    pressed += 1;
  });
  control.addEventListener("keydown", () => {
    pressed += 1;
  });
  expect(fireEvent.click(control)).toBe(false);
  expect(fireEvent.keyDown(control, { key: "Enter" })).toBe(false);
  expect(fireEvent.keyDown(control, { key: " " })).toBe(false);
  expect(pressed).toBe(0);

  await waitFor(() => expect(replayEnded).toBe(true), { timeout: 4000 });
  // The replay's own rows, pressed once it is over: the press now arrives.
  await waitFor(
    () => {
      const live = view.getByText(PLAIN_REPLY).closest("[data-message-id]");
      if (!live) throw new Error("No message row");
      if (!live.contains(control)) live.append(control);
      expect(fireEvent.click(control)).toBe(true);
      expect(pressed).toBeGreaterThan(0);
    },
    { timeout: 4000 },
  );
  control.remove();
}, 10_000);

/*
 * Only the stored copy waits for the replay. A message sent meanwhile is not queued behind it: a
 * replay is no turn, and "Queued" under a message with nothing ahead of it, and no "Thinking", read
 * as OpenBot doing nothing for as long as the replay took. It is sent, drawn at once with "Thinking"
 * under it, and its run waits for the join as every turn's does.
 */
test("a message sent while the replay runs is drawn at once, with Thinking, and not queued", async () => {
  const turn = turns[0];
  if (!turn) throw new Error("No turn");
  script = replaying(turn.replay());
  storing(turn.stored);
  roster();

  const view = opened();
  await sleep(200);
  expect(replayEnded).toBe(false);

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "One more thing.",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => {
    expect(shown(view.container, "One more thing.")).toBe(1);
    expect(
      view
        .getAllByRole("status")
        .some((status) => status.textContent?.trim() === "Thinking"),
    ).toBe(true);
  });
  expect(replayEnded).toBe(false);
  expect(
    view.container.querySelector("[aria-label^='Remove queued message']"),
  ).toBeNull();

  /*
   * The turn it started ends in this test, not in the next. Its run goes on when the conversation
   * closes, as a person's does (src/lib/copilot/kept-agents.ts), and ended in whichever test came
   * next: that test's open conversation read its history again for a turn it never had, and a
   * store answering later reads with a failure said "Couldn't load earlier messages".
   */
  await waitFor(
    () =>
      expect(
        view
          .queryAllByRole("status")
          .some((status) => status.textContent?.trim() === "Thinking"),
      ).toBe(false),
    { timeout: 8000 },
  );
}, 15_000);

/** Longer than the join's deadline (`JOIN_DEADLINE_MS`, 1500 ms), which ends the join part way. */
const SLOW_REPLAY_MS = 2500;
/** The stored copy is drawn within this: well before a slow replay could bring the same words. */
const STORED_COPY_MS = 1000;

const LOADING = { name: "Loading this conversation" };
const COULD_NOT_LOAD = /Couldn't load earlier messages\./;

/*
 * A replay slower than the join's deadline is ended part way, and the read taken with the join takes
 * its place, not a second read of the same page. Until it is on the agent the stored copy stays up:
 * never the half-replayed agent in between, nothing typed out again, and the very same rows once the
 * read has landed.
 */
test("a replay slower than the deadline keeps the stored copy up until the history replaces it", async () => {
  script = replaying(plainReplay(), SLOW_REPLAY_MS);
  storing(plainStored);
  // The roster's line is the stored reply's: nothing after the opening is read for it.
  roster(false, PLAIN_REPLY);

  const view = opened();
  const reply = await view.findByText(PLAIN_REPLY, undefined, {
    timeout: STORED_COPY_MS,
  });
  // Looked at every 20 ms from the stored copy until well after the read that replaces it.
  const from = Date.now();
  // Clock-bound on purpose: a hold, proving the stored copy stays up, unchanged, through the slow replay and the read after it.
  while (Date.now() - from < 4500) {
    expect(shown(view.container, PLAIN_USER)).toBe(1);
    expect(shown(view.container, PLAIN_REPLY)).toBe(1);
    expect(view.queryByRole("status", LOADING)).toBeNull();
    await sleep(20);
  }

  expect(historyReads).toBe(1);
  expect(reply.isConnected).toBe(true);
  expect(view.getByText(PLAIN_REPLY)).toBe(reply);
}, 15_000);

/*
 * A turn that ended just before opening, which the store was a beat behind on when the join's read
 * was taken, and a replay slower than the deadline. The roster's line for it is what says the
 * history lacks it: it is read for after the opening, until the store has it, and shown once.
 */
test("a turn the store was behind on at a slow opening comes in from the roster's line", async () => {
  const LATE_USER = "And the launch?";
  const LATE_REPLY = "The launch moved to Thursday.";
  const late = [
    ...plainStored(),
    { id: "late-user", role: "user", content: LATE_USER },
    { id: "late-reply", role: "assistant", content: LATE_REPLY },
  ];
  script = replaying(plainReplay(), SLOW_REPLAY_MS);
  history = async (read) => {
    await new Promise((resolve) => setTimeout(resolve, HISTORY_MS));
    return NativeResponse.json({
      messages: read === 1 ? plainStored() : late,
    });
  };
  roster(false, LATE_REPLY);

  const view = opened();
  await view.findByText(PLAIN_REPLY, undefined, { timeout: STORED_COPY_MS });
  const reply = await view.findByText(LATE_REPLY, undefined, {
    timeout: SLOW_REPLAY_MS + 4000,
  });
  // Past every retry a read for the roster's line would be given.
  await sleep(3000);

  expect(view.queryByText(COULD_NOT_LOAD)).toBeNull();
  expect(shown(view.container, PLAIN_REPLY)).toBe(1);
  expect(shown(view.container, LATE_USER)).toBe(1);
  expect(shown(view.container, LATE_REPLY)).toBe(1);
  expect(reply.isConnected).toBe(true);
}, 20_000);

/*
 * A store with nothing in it yet has nothing to show early: the conversation goes on loading until
 * the replay brings what it holds, rather than drawing an empty conversation in the meantime.
 */
test("an empty stored history leaves the conversation loading until the replay ends", async () => {
  script = replaying(plainReplay());
  history = async (read) => {
    await new Promise((resolve) => setTimeout(resolve, HISTORY_MS));
    return NativeResponse.json({
      messages: read === 1 ? [] : plainStored(),
    });
  };
  roster();

  const view = opened();
  await waitFor(() => expect(historyReads).toBe(1));
  await sleep(200);

  expect(replayEnded).toBe(false);
  expect(view.queryByRole("status", LOADING)).not.toBeNull();

  await view.findByText(PLAIN_REPLY, undefined, { timeout: 4000 });
  expect(view.queryByRole("status", LOADING)).toBeNull();
}, 10_000);

/*
 * The replay holds the agent running whether or not anything runs, and the stored copy is a
 * conversation at rest: a last message of the person's with no reply (a turn that failed) has no
 * "Thinking" under it, and the conversation does not say it is busy.
 */
test("the stored copy is drawn at rest while the replay runs", async () => {
  script = replaying([]);
  storing(() => [{ id: "plain-user", role: "user", content: PLAIN_USER }]);
  roster();

  const view = opened();
  await view.findByText(PLAIN_USER, undefined, { timeout: STORED_COPY_MS });

  expect(replayEnded).toBe(false);
  expect(view.queryByText("Thinking")).toBeNull();
  expect(
    view.container
      .querySelector("[data-transcript-column]")
      ?.getAttribute("aria-busy"),
  ).toBe("false");
}, 10_000);

/*
 * The read taken with the join can be older than the replay: a turn still going when it was taken
 * is in it only in part. Where the replay drew that reply in pieces (a gateway that dropped some),
 * the store's copy wins the merge, so the read the screen is left with must be one taken after the
 * turn, not the part the early read held.
 */
test("a reply the early read held only part of is not cut short to that part", async () => {
  const PART = "The cycle is on";
  // The replay's copy lost its first piece, so it does not start with the store's.
  const PIECES = "cycle is on track and nothing is blocked.";
  history = async (read) => {
    await new Promise((resolve) => setTimeout(resolve, HISTORY_MS));
    return NativeResponse.json({
      messages: plainStored(read === 1 ? PART : PLAIN_REPLY),
    });
  };
  script = replaying(plainReplay(PIECES));
  // No line of the Bot's on the roster, so no other read comes to put it right.
  roster(false, null);

  const view = opened();
  await waitFor(() => expect(replayEnded).toBe(true), { timeout: 4000 });
  await sleep(1000);

  expect(shown(view.container, PLAIN_REPLY)).toBe(1);
}, 10_000);

/*
 * A conversation that couldn't load its history says so, and is joined again when OpenBot answers
 * again. When the read taken with that join brings the history, the notice goes with it, rather
 * than saying the history couldn't be loaded above the history.
 */
test("a stored copy that comes after a failed read takes the failure notice down", async () => {
  let failing = true;
  history = async () => {
    await new Promise((resolve) => setTimeout(resolve, HISTORY_MS));
    return failing
      ? NativeResponse.json({ error: "unavailable" }, { status: 503 })
      : NativeResponse.json({ messages: plainStored() });
  };
  // The first join finds nothing; the second replays the turn, after the stored copy is drawn.
  const first = replaying([]);
  const second = replaying(plainReplay());
  script = (send, join) => (join === 1 ? first : second)(send, join);
  roster();
  // Inside OpenBot Desktop connected to an OpenBot somewhere else, where OpenBot can stop answering.
  queryClient.setQueryData(desktopKeys.connection, {
    mode: "connected",
    address: "https://openbot.example",
  });

  try {
    const view = opened();
    await view.findByText(COULD_NOT_LOAD, undefined, { timeout: 15_000 });

    failing = false;
    noteNoAnswer(new TypeError("Failed to fetch"));
    await sleep(50);
    await act(() => noteAnswer(new NativeResponse(null, { status: 200 })));

    await view.findByText(PLAIN_REPLY, undefined, { timeout: STORED_COPY_MS });
    expect(joins).toBe(2);
    expect(view.queryByText(COULD_NOT_LOAD)).toBeNull();
  } finally {
    await noteAnswer(new NativeResponse(null, { status: 200 }));
  }
}, 30_000);
