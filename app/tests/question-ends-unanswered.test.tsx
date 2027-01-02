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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MotionGlobalConfig } from "motion/react";
import { ChannelChat } from "@/components/channels/channel-chat";
import { GALLERY as DECISIONS } from "@/components/gallery/decisions";
import { GALLERY as FORMS } from "@/components/gallery/form";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { GALLERY_COMPONENTS } from "@/lib/copilot/gallery-registry";
import { GalleryTools } from "@/lib/copilot/gallery-tools";
import { forgetAgents } from "@/lib/copilot/kept-agents";
import { queryClient } from "@/query-client";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
import {
  ANNOUNCE_COMPONENTS_PATH,
  announcedResponse,
  botComponentsPath,
  botComponentsResponse,
} from "./components-api";
import { settleReactWork } from "./settle-react-work";
import { whenReady } from "./stop-when-ready";

/**
 * A QUESTION SAYS HOW IT ENDED, WHOEVER ENDED IT.
 *
 * FOUND IN DOGFOODING (Dec 2026): a stock AG-UI agent refused a question it had started, and its card
 * said "Sending…" for good, after a reload too. A card read any result that wasn't the person's own
 * answer as an answer still on its way.
 *
 * Driven as the app runs: the real chat, the real question tools and the CopilotKit core running the
 * calls. The runtime is played at the HTTP boundary by an agent that knows nothing about OpenBot: it
 * streams plain AG-UI events and keeps the thread, which is what a reload reads.
 */

const NativeResponse = globalThis.Response;
const SINCE = "2026-12-28T09:00:00.000Z";
const GALLERY = [...DECISIONS, ...FORMS];
const CALL = "question-call";

/** Each question a Bot can put to the person, and how the person answers it. */
const QUESTIONS = [
  {
    name: "askApproval",
    title: "Refund this order?",
    args: {
      title: "Refund this order?",
      summary: "The customer was charged twice.",
      approveLabel: "Refund",
    },
    send: "Refund",
    answer: { decision: "approved" },
  },
  {
    name: "askChoice",
    title: "Where should this go?",
    args: {
      title: "Where should this go?",
      options: [
        { id: "staging", label: "Staging" },
        { id: "production", label: "Production" },
      ],
    },
    send: "Staging",
    answer: { choice: "staging", label: "Staging" },
  },
  {
    name: "askForm",
    title: "Plan your next project",
    args: {
      title: "Plan your next project",
      fields: [{ id: "team", label: "Team name", type: "text" }],
      submitLabel: "Send my plan",
    },
    send: "Send my plan",
    answer: { status: "submitted", values: {} },
  },
] as const;
type Question = (typeof QUESTIONS)[number];

let bots = 0;
let bot = "";
let channel: AgentChannel;
let stored: Message[] = [];
let runs: RunAgentInput[] = [];
/** What the agent streams for each run, between its start and whatever ends it. */
let turns: ((input: RunAgentInput) => unknown[])[] = [];
let originalFetch: typeof fetch;
let originalSocket: typeof WebSocket;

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

const step = (question: Question): Message => ({
  id: "question-step",
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id: CALL,
      type: "function",
      function: {
        name: question.name,
        arguments: JSON.stringify(question.args),
      },
    },
  ],
});

const result = (content: unknown) =>
  ({
    id: "question-result",
    role: "tool",
    toolCallId: CALL,
    content,
  }) as Message;

/** The question asked, as any AG-UI agent streams a call. */
const asks = (question: Question) => [
  {
    type: "TOOL_CALL_START",
    toolCallId: CALL,
    toolCallName: question.name,
    parentMessageId: "question-step",
  },
  {
    type: "TOOL_CALL_ARGS",
    toolCallId: CALL,
    delta: JSON.stringify(question.args),
  },
  { type: "TOOL_CALL_END", toolCallId: CALL },
];

const answers = (content: unknown) => ({
  type: "TOOL_CALL_RESULT",
  messageId: "question-result",
  toolCallId: CALL,
  role: "tool",
  content,
});

const finished = (input: RunAgentInput) => ({
  type: "RUN_FINISHED",
  threadId: input.threadId,
  runId: input.runId,
});

/** Keep what a run left in the thread, as the platform does: the person's part, then the agent's. */
function keep(input: RunAgentInput, ...messages: Message[]) {
  const held = new Set(stored.map((message) => message.id));
  const answered = new Set(
    messages.flatMap((message) =>
      message.role === "tool" ? [message.toolCallId] : [],
    ),
  );
  stored = [
    ...stored,
    ...input.messages.filter(
      (message) =>
        !held.has(message.id) &&
        !(message.role === "tool" && answered.has(message.toolCallId)),
    ),
    ...messages,
  ];
}

beforeAll(() => {
  // `import.meta.glob` is Vite's, so under `bun test` the registry finds no gallery modules.
  GALLERY_COMPONENTS.push(...GALLERY);
  // happy-dom runs no animation, so a part leaving the card would never go.
  MotionGlobalConfig.skipAnimations = true;
  GlobalRegistrator.register({ url: "http://localhost/" });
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
      const request = input instanceof Request ? input : new Request(url, init);
      const path = url.pathname;
      if (path.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [bot]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (path.endsWith("/connect"))
        return sse([
          { type: "RUN_STARTED", threadId: channel.threadId, runId: "join" },
          { type: "MESSAGES_SNAPSHOT", messages: stored },
          { type: "RUN_FINISHED", threadId: channel.threadId, runId: "join" },
        ]);
      if (path.endsWith("/run")) {
        const body = RunAgentInputSchema.parse(await request.json());
        runs.push(body);
        const turn = turns.shift();
        return sse([
          {
            type: "RUN_STARTED",
            threadId: body.threadId,
            runId: body.runId,
          },
          ...(turn?.(body) ?? [finished(body)]),
        ]);
      }
      if (/\/threads\/[^/]+\/messages$/.test(path))
        return NativeResponse.json({ messages: stored });
      const listed = answerBotsList(url, init, { visible: [] });
      if (listed) return listed;
      if (path === botGrantsPath(bot)) return botGrantsResponse();
      if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
        return new NativeResponse(null, { status: 204 });
      if (path === ANNOUNCE_COMPONENTS_PATH) return announcedResponse();
      if (path === botComponentsPath(bot))
        return botComponentsResponse(
          GALLERY.map(({ name, description }) => ({ name, description })),
        );
      return NativeResponse.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: () => undefined },
  );
});

function fresh() {
  cleanup();
  forgetAgents();
  bots += 1;
  bot = `question-bot-${bots}`;
  channel = {
    id: `question-channel-${bots}`,
    name: "Question test",
    agentIds: [bot],
    threadId: `question-thread-${bots}`,
    active: true,
    lastMessageAt: SINCE,
  };
  stored = [];
  runs = [];
  turns = [];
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
            createdAt: SINCE,
            pinned: false,
            lastReadAt: null,
          } satisfies ChannelSummary,
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
}
beforeEach(fresh);
afterEach(() => {
  cleanup();
  forgetAgents();
});
afterAll(async () => {
  await settleReactWork();
  MotionGlobalConfig.skipAnimations = false;
  for (const component of GALLERY)
    GALLERY_COMPONENTS.splice(GALLERY_COMPONENTS.indexOf(component), 1);
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalSocket;
  GlobalRegistrator.unregister();
});

function open() {
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ActiveBotProvider>
          <GalleryTools />
          <ChannelChat channel={channel} runtimeAgentId={bot} />
        </ActiveBotProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
type View = ReturnType<typeof open>;

/** The page closed and opened again: nothing but the thread is left. */
function reopen(): View {
  cleanup();
  forgetAgents();
  return open();
}

/** What Claude's Agent SDK answers a call its host cancelled with. */
const REFUSED =
  "The user doesn't want to proceed with this tool use. The tool use was rejected.";

const userOf = (view: View) =>
  userEvent.setup({ document: view.container.ownerDocument });

async function ask(view: View) {
  const user = userOf(view);
  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    "Go ahead",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
}

/** The question's card, as drawn now. */
async function cardOf(view: View, question: Question): Promise<HTMLElement> {
  return waitFor(
    () => {
      const card = view.getByText(question.title).closest("figure");
      expect(card).toBeTruthy();
      return card as HTMLElement;
    },
    { timeout: 5_000 },
  );
}

/** Where the question stands, as its card says it. */
function standing(card: HTMLElement, question: Question): string {
  const said = card.textContent ?? "";
  if (said.includes("Sending…")) return "sending";
  if (said.includes("Not answered")) return "not answered";
  const send = within(card).queryByRole("button", { name: question.send });
  if (send && !send.hasAttribute("disabled")) return "answerable";
  return said.includes("Waiting on you") ? "waiting" : "answered";
}

/** The card settles on `expected`, and is still there a moment later. */
async function stands(view: View, question: Question, expected: string) {
  const now = async () => standing(await cardOf(view, question), question);
  await waitFor(async () => expect(await now()).toBe(expected), {
    timeout: 5_000,
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(await now()).toBe(expected);
}

/** Every standing the card was drawn in while it was watched. */
function watch(question: Question) {
  const seen = new Set<string>();
  const observer = new MutationObserver(() => {
    for (const card of document.querySelectorAll("figure"))
      if (card.textContent?.includes(question.title))
        seen.add(standing(card as HTMLElement, question));
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
  return { seen, stop: () => observer.disconnect() };
}

async function answer(view: View, question: Question) {
  const card = await cardOf(view, question);
  await stands(view, question, "answerable");
  await userOf(view).click(
    within(card).getByRole("button", { name: question.send }),
  );
}

/** The question asked and left open, for the page to answer. */
const leavesOpen = (question: Question) => (input: RunAgentInput) => {
  keep(input, step(question));
  return [...asks(question), finished(input)];
};

/** Each way a Bot ends its own question before its run is over. */
const ENDED_BY_THE_BOT: Record<
  string,
  (question: Question) => (input: RunAgentInput) => unknown[]
> = {
  "answers its own question with a refusal": (question) => (input) => {
    keep(input, step(question), result(REFUSED));
    return [...asks(question), answers(REFUSED), finished(input)];
  },
  "answers it with a refusal in parts": (question) => (input) => {
    const parts = [{ type: "text", text: REFUSED }];
    keep(input, step(question), result(parts));
    return [...asks(question), answers(parts), finished(input)];
  },
  "hands back a conversation that holds its refusal": (question) => (input) => {
    keep(input, step(question), result(REFUSED));
    return [
      ...asks(question),
      { type: "MESSAGES_SNAPSHOT", messages: stored },
      finished(input),
    ];
  },
  // The server answers a failed run's open calls before it passes the failure on.
  "fails after asking, its question not run": (question) => (input) => {
    const notRun =
      "Not run: the Bot stopped with a problem on its side before this step ran.";
    keep(input, step(question), result(notRun));
    return [
      ...asks(question),
      answers(notRun),
      { type: "RUN_ERROR", message: "The agent stopped." },
    ];
  },
};

/**
 * What OpenBot's server answers a call to a tool the Bot doesn't hold in that run, in its own words
 * (its `notAToolYouHold`): a task's turn the server runs holds none of these questions, and a built-in
 * Bot and a Bot at its own address are answered alike.
 */
const notHeld = (name: string) =>
  `Refused: you hold no tool named ${name}, so nothing ran. If you hold more tools than you were shown, find the one you need with search_tools and call it by the name it returns; otherwise do this another way or say you could not.`;

/** The state a question's card carries. */
async function stateOf(view: View, question: Question): Promise<string | null> {
  return (await cardOf(view, question)).getAttribute("data-state");
}

/** The card settles on the state `expected`, and is still there a moment later. */
async function holds(view: View, question: Question, expected: string) {
  await waitFor(
    async () => expect(await stateOf(view, question)).toBe(expected),
    {
      timeout: 5_000,
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(await stateOf(view, question)).toBe(expected);
}

/** Every state the card carried while it was watched. */
function watchStates(question: Question) {
  const seen = new Set<string>();
  const observer = new MutationObserver(() => {
    for (const card of document.querySelectorAll("figure[data-state]"))
      if (card.textContent?.includes(question.title))
        seen.add(card.getAttribute("data-state") ?? "");
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
  });
  return { seen, stop: () => observer.disconnect() };
}

/** Each way a question the server turned away reaches the page. */
const TURNED_AWAY: Record<
  string,
  (question: Question) => (input: RunAgentInput) => unknown[]
> = {
  // Live: the server answers the call in the run, as it does for any Bot.
  "answers it in the run": (question) => (input) => {
    keep(input, step(question), result(notHeld(question.name)));
    return [
      ...asks(question),
      answers(notHeld(question.name)),
      finished(input),
    ];
  },
  // As the server keeps it: the tool message carries the refusal as its error too.
  "hands back the conversation it keeps": (question) => (input) => {
    keep(input, step(question), {
      ...result(notHeld(question.name)),
      error: notHeld(question.name),
    } as Message);
    return [
      ...asks(question),
      { type: "MESSAGES_SNAPSHOT", messages: stored },
      finished(input),
    ];
  },
  // A Bot on the Claude Agent SDK harness, which wraps an answer the model reads as an error.
  "answers it wrapped as an error": (question) => (input) => {
    const wrapped = JSON.stringify({
      error: true,
      content: notHeld(question.name),
    });
    keep(input, step(question), result(wrapped));
    return [...asks(question), answers(wrapped), finished(input)];
  },
};

for (const question of QUESTIONS) {
  for (const [how, turn] of Object.entries(TURNED_AWAY))
    test(`${question.name}: a question the server turned away before it ran says it didn't run, never not answered, after a reload too (${how})`, async () => {
      turns = [turn(question)];
      const view = open();
      const drawn = watchStates(question);
      await ask(view);
      await holds(view, question, "not-run");
      await holds(reopen(), question, "not-run");
      drawn.stop();
      expect([...drawn.seen]).not.toContain("not-answered");
      // Nobody was asked, so nothing went back to the Bot.
      expect(runs).toHaveLength(1);
    }, 20_000);

  for (const [how, turn] of Object.entries(ENDED_BY_THE_BOT))
    test(`${question.name}: a Bot that ${how} leaves it not answered, after a reload too`, async () => {
      turns = [turn(question)];
      const view = open();
      const drawn = watch(question);
      await ask(view);
      await stands(view, question, "not answered");
      await stands(reopen(), question, "not answered");
      drawn.stop();
      expect([...drawn.seen]).not.toContain("sending");
      // The question was never put to anyone, so nothing went back to the Bot.
      expect(runs).toHaveLength(1);
    }, 20_000);

  test(`${question.name}: an answer the Bot didn't take is not left sending, or said to be given`, async () => {
    turns = [
      leavesOpen(question),
      (input) => {
        keep(input, result(REFUSED));
        return [
          { type: "MESSAGES_SNAPSHOT", messages: stored },
          finished(input),
        ];
      },
    ];
    const view = open();
    await ask(view);
    await answer(view, question);
    await waitFor(() => expect(runs).toHaveLength(2));
    await stands(view, question, "not answered");
    // The Bot's refusal can arrive as the card folds. Its first, positive badge must be gone too.
    const card = await cardOf(view, question);
    expect(
      [...card.querySelectorAll("[data-badge]")].map((badge) =>
        badge.getAttribute("data-badge"),
      ),
    ).toEqual(["neutral"]);
    await stands(reopen(), question, "not answered");
  }, 20_000);

  test(`${question.name}: stopping the Bot while it waits ends the question`, async () => {
    turns = [leavesOpen(question)];
    const view = open();
    await ask(view);
    await stands(view, question, "answerable");
    await userOf(view).click(
      await whenReady(view.getByRole("button", { name: "Stop the Bot" })),
    );
    await stands(view, question, "not answered");
  }, 20_000);

  // AG-UI: a call a run leaves open is the page's to answer, whether the run finished or failed.
  for (const [how, ends] of [
    ["finishes", finished],
    [
      "fails",
      () => ({ type: "RUN_ERROR", message: "Overloaded", code: "OVERLOADED" }),
    ],
  ] as const)
    test(`${question.name}: a run that ${how} with its question open can still be answered`, async () => {
      turns = [
        (input) => {
          keep(input, step(question));
          return [...asks(question), ends(input)];
        },
      ];
      const view = open();
      await ask(view);
      await answer(view, question);
      await waitFor(() => expect(runs).toHaveLength(2));
      const sent = runs[1]?.messages.find((message) => message.role === "tool");
      expect(JSON.parse(String(sent?.content))).toEqual(question.answer);
      await stands(view, question, "answered");
    }, 20_000);

  test(`${question.name}: a call only handed to the page is still waiting, never drawn as over`, async () => {
    turns = [
      (input) => {
        keep(input, step(question), result("Forwarded to client"));
        return [
          ...asks(question),
          answers("Forwarded to client"),
          finished(input),
        ];
      },
    ];
    const view = open();
    const drawn = watch(question);
    await ask(view);
    await stands(view, question, "answerable");
    drawn.stop();
    expect([...drawn.seen]).not.toContain("not answered");
    expect([...drawn.seen]).not.toContain("sending");
  }, 20_000);
}
