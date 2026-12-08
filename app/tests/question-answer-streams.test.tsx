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
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BotsNavBadge } from "@/components/bot-profile/attention";
import { ChannelChat } from "@/components/channels/channel-chat";
import type { Question } from "@/lib/api/generated/model";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import {
  answerBotAttention,
  answerBotsList,
  attentionOf,
  botPath,
} from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";

/**
 * The Bot asked the person a question in their conversation ("Which city?"), and they answered it
 * there ("Chicago"). The Bot's work on that answer streams in the conversation as it happens, and
 * Stop stops it, like any turn.
 *
 * It used to be handed to the server to resume out of sight: the screen said "reading your answer"
 * for as long as the whole turn took, with no steps and no Stop, and then drew every step at once.
 *
 * The runtime and the approvals routes are played at the HTTP boundary, the way they behave
 * (`server/tests/question-answer-in-conversation.integration.test.ts` holds the server to its half).
 * Everything above it is the real provider, the real ChannelChat and the real transcript.
 */

type ChannelCache = InfiniteData<ChannelPage>;
const NativeResponse = globalThis.Response;
const BOT = "picked-harness";
const channel: AgentChannel = {
  id: "weekend-channel",
  name: "Personal Assistant",
  agentIds: [BOT],
  threadId: "weekend-thread",
  active: true,
  lastMessageAt: "2026-11-06T00:00:00.000Z",
};
const QUESTION = "Which city should I look for weekend plans in?";
const ASKED: Message[] = [
  { id: "person", role: "user", content: "Find weekend plans" },
  {
    id: "asks",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "ask-call",
        type: "function",
        function: {
          name: "ask_person",
          arguments: JSON.stringify({ question: QUESTION }),
        },
      },
    ],
  },
  {
    id: "asked",
    role: "tool",
    toolCallId: "ask-call",
    content:
      "Put to the person in the source conversation; the question is saved awaiting their reply",
  },
];
const WORKING = "Looking up what's on in Chicago this weekend";
const PUT_TO_PERSON =
  "Put to the person in the source conversation; the question is saved awaiting their reply";

let originalFetch: typeof fetch;
/** Whether the question is waiting on the person, as the server's inbox and badge count it. */
let open = true;
let parts: Question["parts"];
/** The thread's stored messages, as a reload reads them. */
let history: Message[] = ASKED;
/** The next run asks the question (and saves it, as the server does) rather than working. */
let nextRunAsks = false;
let answers: unknown[] = [];
let runs: RunAgentInput[] = [];
let stopRequests: string[] = [];
let finishRun: (() => void) | null = null;

function frames(events: unknown[]) {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
}

/**
 * A run that asks the person, as the Bot's first turn does. The call streams first; the server saves
 * the question when it carries the call out, a moment later, and the run then ends on its result.
 */
function asks(input: RunAgentInput): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(
        encoder.encode(
          frames([
            {
              type: "RUN_STARTED",
              threadId: input.threadId,
              runId: input.runId,
            },
            {
              type: "TOOL_CALL_START",
              toolCallId: "ask-call",
              toolCallName: "ask_person",
              parentMessageId: "asks",
            },
            {
              type: "TOOL_CALL_ARGS",
              toolCallId: "ask-call",
              delta: JSON.stringify({ question: QUESTION }),
            },
            { type: "TOOL_CALL_END", toolCallId: "ask-call" },
          ]),
        ),
      );
      setTimeout(() => {
        open = true;
        controller.enqueue(
          encoder.encode(
            frames([
              {
                type: "TOOL_CALL_RESULT",
                messageId: "asked",
                toolCallId: "ask-call",
                content: PUT_TO_PERSON,
                role: "tool",
              },
              {
                type: "RUN_FINISHED",
                threadId: input.threadId,
                runId: input.runId,
              },
            ]),
          ),
        );
        controller.close();
      }, 200);
    },
  });
  return new NativeResponse(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

/** A run that streams the start of its work and waits, as a Bot still working does. */
function run(input: RunAgentInput): Response {
  if (nextRunAsks) {
    nextRunAsks = false;
    return asks(input);
  }
  runs.push(input);
  const messageId = `reply-${input.runId}`;
  const opening = [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: WORKING },
  ];
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode(frames(opening)));
      finishRun = () => {
        finishRun = null;
        controller.enqueue(
          encoder.encode(
            frames([
              { type: "TEXT_MESSAGE_END", messageId },
              {
                type: "RUN_FINISHED",
                threadId: input.threadId,
                runId: input.runId,
                outcome: { type: "cancelled" },
              },
            ]),
          ),
        );
        controller.close();
      };
    },
  });
  return new NativeResponse(body, {
    headers: { "content-type": "text/event-stream" },
  });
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
      const bots = answerBotsList(url, init, { visible: [] });
      if (bots) return bots;
      if (url.pathname === botGrantsPath(BOT)) return botGrantsResponse();
      if (url.pathname === botPath(BOT))
        return NativeResponse.json({
          bot: { id: BOT, visibility: "public", canManage: true },
        });
      if (url.pathname === botComponentsPath(BOT))
        return botComponentsResponse();
      const waiting = answerBotAttention(url, init, {
        bots: [
          attentionOf(BOT, channel.name, {
            questions: open ? 1 : 0,
            notify: "none",
          }),
        ],
      });
      if (waiting) return waiting;
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      // The question the Bot is waiting on, in this conversation, until it is answered.
      {
        const approvals = approvalInboxResponse(url.pathname, {
          enabled: true,
          requests: [],
          rules: [],
          teamRules: [],
          questions: open
            ? [
                {
                  id: "q-1",
                  botId: BOT,
                  conversationBotId: BOT,
                  threadId: channel.threadId,
                  channelId: channel.id,
                  question: QUESTION,
                  parts,
                  createdAt: "2026-11-06T00:00:00.000Z",
                },
              ]
            : [],
        });
        if (approvals) return approvals;
      }
      /*
       * As the server answers it: a question the person's own turn asked, answered in its
       * conversation, is closed and left to that conversation to run. Anything else is queued.
       */
      if (
        url.pathname ===
        "/api/v2/organizations/default/people/me/questions/q-1/respond"
      ) {
        const body = (await request().json()) as { inConversation?: boolean };
        answers.push(body);
        open = false;
        return NativeResponse.json({
          id: "q-1",
          continueHere: body.inConversation === true,
        });
      }
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect"))
        return new NativeResponse(frames([]), {
          headers: { "content-type": "text/event-stream" },
        });
      if (url.pathname.endsWith("/run"))
        return run(RunAgentInputSchema.parse(await request().json()));
      const stop = url.pathname.match(/\/agent\/[^/]+\/stop\/([^/]+)$/);
      if (stop) {
        stopRequests.push(decodeURIComponent(stop[1] ?? ""));
        finishRun?.();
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
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: history });
      throw new Error(`Unexpected fixture request: ${url.pathname}`);
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
/*
 * A fresh cache before each case as well as after it. The cache is the app's own module, shared with
 * every test file bun walks into this process first, and one of those can leave a read of the inbox
 * in flight that never settles: a new screen then waits on that read rather than making its own, and
 * never learns the Bot asked anything. That is how this file failed in CI, where the walk order
 * differs from a Mac's.
 */
beforeEach(() => {
  queryClient.clear();
});
afterEach(() => {
  // A case that failed mid-turn leaves its run's stream open: end it here, or it ends inside the next case.
  try {
    finishRun?.();
  } catch {
    // Its reader had already let it go.
  }
  cleanup();
  queryClient.clear();
  open = true;
  parts = undefined;
  history = ASKED;
  nextRunAsks = false;
  answers = [];
  runs = [];
  stopRequests = [];
  finishRun = null;
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function conversation() {
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: "2026-11-06T00:00:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <BotsNavBadge />
        <ChannelChat channel={channel} runtimeAgentId={BOT} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

test("a suggested answer continues the conversation without typing", async () => {
  parts = [
    {
      header: "Destination",
      question: QUESTION,
      options: ["Chicago", "Boston"],
    },
  ];
  const view = conversation();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await view.findByRole("radio", { name: "Boston" }));
  await user.click(view.getByRole("button", { name: "Send answer" }));

  await waitFor(() =>
    expect(answers).toEqual([
      { response: "Destination: Boston", inConversation: true },
    ]),
  );
  await view.findByText(WORKING, {}, { timeout: 5_000 });
  expect(runs[0]?.messages.at(-1)).toMatchObject({
    role: "user",
    content: expect.stringContaining("Destination: Boston"),
  });
});

/*
 * Seen on OpenBot Cloud: the Bot asked one question, its card sat on the message box, and the box
 * still said "Ask anything". The person could not tell where to answer it. While it waits, the box
 * says the next message is the answer, and a screen reader calls it the same; once it is answered,
 * the box is a message box again.
 */
test("while the Bot waits on one question the box asks for the answer, and goes back once it is sent", async () => {
  const view = conversation();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await view.findByRole("region", {
    name: `${channel.name} is waiting on your answer`,
  });
  const composer = () =>
    view.container.querySelector('form[data-slot="composer"]');

  const box = await view.findByRole("textbox", { name: "Type your answer" });
  expect(composer()?.textContent).toContain("Type your answer…");
  expect(composer()?.textContent).not.toContain("Ask anything");
  expect(view.queryByRole("textbox", { name: "Message" })).toBeNull();

  await user.type(box, "Chicago");
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() =>
    expect(answers).toEqual([{ response: "Chicago", inConversation: true }]),
  );
  await waitFor(() =>
    expect(
      view.queryByRole("region", {
        name: `${channel.name} is waiting on your answer`,
      }),
    ).toBeNull(),
  );
  await view.findByRole("textbox", { name: "Message" });
  expect(view.queryByRole("textbox", { name: "Type your answer" })).toBeNull();
  // The Bot's turn on the answer ends, and the empty box says "Ask anything" again. The first case
  // in the file starts the conversation cold, which on a CI runner took longer than a second.
  await view.findByText(WORKING, {}, { timeout: 5_000 });
  finishRun?.();
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
  );
  await waitFor(() =>
    expect(composer()?.textContent).toContain("Ask anything"),
  );
  expect(composer()?.textContent).not.toContain("Type your answer…");
  expect(runs).toHaveLength(1);
});

test("the Bot's work on an answer streams in the conversation, and Stop stops it", async () => {
  const view = conversation();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  // The Bot is waiting on the person, and says so above the composer.
  await view.findByRole("region", {
    name: `${channel.name} is waiting on your answer`,
  });
  await view.findByText("Find weekend plans");

  await user.type(
    await view.findByRole("textbox", { name: "Type your answer" }),
    "Chicago",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));

  await waitFor(() => expect(answers).toMatchObject([{ response: "Chicago" }]));
  // The answer is this conversation's next turn, run here, with the question it answers.
  await waitFor(() => expect(runs).toHaveLength(1));
  expect(answers).toEqual([{ response: "Chicago", inConversation: true }]);
  expect(runs[0]?.threadId).toBe(channel.threadId);
  expect(runs[0]?.messages.at(-1)).toEqual({
    id: "person-response:q-1",
    role: "user",
    content: `In response to your question: ${QUESTION}\n\nChicago`,
  });

  // Its work shows while it is happening, not all at once at the end, and it can be stopped.
  await view.findByText(WORKING);
  expect(view.getByText("Chicago")).toBeTruthy();
  expect(view.queryByText(/is reading your answer/)).toBeNull();
  await user.click(await view.findByRole("button", { name: "Stop the Bot" }));
  await waitFor(() => expect(stopRequests).toEqual([channel.threadId]));
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
  );
  // The question is answered: the notice is gone, and nothing else was sent.
  await waitFor(() =>
    expect(
      view.queryByRole("region", {
        name: `${channel.name} is waiting on your answer`,
      }),
    ).toBeNull(),
  );
  expect(runs).toHaveLength(1);
});

/*
 * The answer carries on the turn the Bot asked in; it is not a new prompt. Counted as one, a
 * conversation of one question drew the turn rail's two marks in the margin, which read as a stray
 * dash left of the transcript.
 */
test("answering the Bot's question keeps the conversation at one turn, with no rail beside it", async () => {
  const view = conversation();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await view.findByRole("region", {
    name: `${channel.name} is waiting on your answer`,
  });
  await view.findByText("Find weekend plans");

  await user.type(
    await view.findByRole("textbox", { name: "Type your answer" }),
    "Chicago",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(runs).toHaveLength(1));
  await view.findByText(WORKING);
  expect(view.getByText("Chicago")).toBeTruthy();
  finishRun?.();
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
  );

  expect(view.container.querySelector('[data-slot="rail-mark"]')).toBeNull();
  expect(view.queryByRole("navigation", { name: "Turns" })).toBeNull();
});

/*
 * The person answered the moment the Bot asked, before the inbox that lists the question was read
 * again, and then stopped the turn their answer started. Their answer went as a plain message, so the
 * question stayed open: once the inbox and the badge were read again, the card asked for an answer
 * already given and the sidebar said a Bot still needed them.
 */
test("an answer given the moment the Bot asks closes the question, even when its turn is stopped", async () => {
  open = false;
  history = [];
  nextRunAsks = true;
  const view = conversation();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, "Find weekend plans");
  await user.click(view.getByRole("button", { name: "Send message" }));
  // The Bot asks, and its run ends on the question.
  await waitFor(() => expect(open).toBe(true));
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
  );
  // The badge's own poll comes round and counts it.
  await queryClient.invalidateQueries({ queryKey: botLifecycleKeys.attention });
  await view.findByRole("img", { name: "1 thing needs you" });

  // Straight away.
  await user.type(box, "Chicago");
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(runs).toHaveLength(1));
  expect(runs[0]?.messages.at(-1)?.id).toBe("person-response:q-1");
  await view.findByText(WORKING);
  await user.click(await view.findByRole("button", { name: "Stop the Bot" }));
  await waitFor(() => expect(stopRequests).toEqual([channel.threadId]));

  // Answered, though the turn it started was stopped: nothing asks again, and nothing counts it.
  expect(answers).toEqual([{ response: "Chicago", inConversation: true }]);
  expect(open).toBe(false);
  // The badge goes now, not on its next poll.
  await waitFor(() =>
    expect(view.queryByRole("img", { name: /needs? you/ })).toBeNull(),
  );
  // And everything read again still says so.
  await queryClient.refetchQueries();
  expect(
    view.queryByRole("region", {
      name: `${channel.name} is waiting on your answer`,
    }),
  ).toBeNull();
  expect(view.queryByRole("img", { name: /needs? you/ })).toBeNull();
});
