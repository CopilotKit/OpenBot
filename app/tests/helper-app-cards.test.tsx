import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  CopilotChatConfigurationProvider,
  CopilotKitProvider,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  DELEGATE_TOOL,
  TASK_REPORT_PREFIX,
} from "@openbot/shared/orchestration";
import { SUBAGENT_TOOL } from "@openbot/shared/subagent";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { dayName, localDay } from "@/components/connector-cards/parts";
import { TooltipProvider } from "@/components/ui/tooltip";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import recorded from "./fixtures/recorded-app-answers.json";
import { settleReactWork } from "./settle-react-work";
import { storedPage } from "./stored-thread";

/**
 * AN APP'S ANSWER IS DRAWN AS ITS CARD WHEREVER THE CALL RAN: IN A HELPER'S THREAD, WITH A TASK'S
 * RESULT IN THE CONVERSATION THAT ASKED, AND WITH THE TURN A SUBTASK WORKED FOR.
 *
 * SEEN IN REAL USE: asked "Is Saturday free on my calendar?", a Bot on GPT handed the read to a task.
 * The task read every calendar with Composio's all-calendars listing and found three leave entries
 * running through Saturday; its result listed them as bullets. No calendar card was drawn anywhere:
 * not in the task's thread, whose answer the reader didn't know (each event wrapped with the calendar
 * it came from, and a compact view with flat text times), and not where the person asked, which held
 * only the handing out and the result.
 *
 * The answers here are the recorded ones (`fixtures/recorded-app-answers.json`: real answers from
 * real runs, every word a person wrote replaced, their shape kept), drawn by the real transcript.
 */

const originalFetch = globalThis.fetch;
/** The threads the history route serves, by id, in the store's own dialect. */
const served = new Map<string, Record<string, unknown>[]>();
/** The tasks the task route serves, by id. */
const tasks = new Map<string, Record<string, unknown>>();

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const approvals = approvalInboxResponse(url.pathname, {
        enabled: false,
        requests: [],
        rules: [],
        teamRules: [],
        questions: [],
      });
      if (approvals) return approvals;
      const thread = /^\/api\/copilotkit\/threads\/([^/]+)\/messages$/.exec(
        url.pathname,
      )?.[1];
      const messages = thread
        ? served.get(decodeURIComponent(thread))
        : undefined;
      if (messages)
        return Response.json(storedPage(messages, url.searchParams));
      const task = /\/tasks\/([^/]+)$/.exec(url.pathname)?.[1];
      const found = task ? tasks.get(decodeURIComponent(task)) : undefined;
      if (found) return Response.json({ task: found });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

beforeEach(() => {
  setCurrentOrganization("default");
});

afterEach(async () => {
  cleanup();
  forgetOpenedLines();
  queryClient.clear();
  served.clear();
  tasks.clear();
  await settleReactWork();
  delete document.documentElement.dataset.redesign;
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

type Recorded = {
  tool: string;
  reads: { kind: string; count: number } | null;
  unread: string[] | null;
  result: string;
};
const answers = recorded as Recorded[];

function answerOf(tool: string): Recorded {
  const found = answers.find((entry) => entry.tool === tool);
  if (!found) throw new Error(`no recorded answer of ${tool}`);
  return found;
}

/** The task's calendar read, as recorded: its name cut short for the wire, and the window it asked. */
const CALENDAR = answerOf(
  "mcp__composio-googlecalendar__GOOGLECALENDAR_EVENTS_LIS_067d437f",
);
const FREE_BUSY = answerOf(
  "mcp__composio-googlecalendar__GOOGLECALENDAR_FREE_BUSY_QUERY",
);
const ASKED_FROM = "2027-01-02T00:00:00-08:00";
const CALENDAR_ARGS = JSON.stringify({
  time_min: ASKED_FROM,
  time_max: "2027-01-03T00:00:00-08:00",
  single_events: true,
  response_detail: "full",
});

const ASKED = "Is Saturday free on my calendar?";
const TASK_ID = "ecb1976b-baa1-4f42-8de3-a723a8d64379";
const TASK_THREAD = "55569917-dab5-89f7-883b-9eba54aafb7f";
const TASK_CONVERSATION = "channel_2798da42-0bb0-464f-b2ed-779519cb88a7";
const RESULT_WORDS =
  "Saturday isn't fully free: three leave entries run through it.";

/** The task's thread as the store keeps it: the ask, its two calendar reads, its answer. */
function taskThread(): Record<string, unknown>[] {
  return [
    { id: "t-ask", role: "user", content: ASKED },
    {
      id: "t-calls",
      role: "assistant",
      toolCalls: [
        { id: "call_busy", name: FREE_BUSY.tool, args: CALENDAR_ARGS },
        { id: "call_list", name: CALENDAR.tool, args: CALENDAR_ARGS },
      ],
    },
    // The store keeps a tool's text answer encoded once more, as a reload reads it back.
    {
      id: "t-busy",
      role: "tool",
      toolCallId: "call_busy",
      content: JSON.stringify(FREE_BUSY.result),
    },
    {
      id: "t-list",
      role: "tool",
      toolCallId: "call_list",
      content: JSON.stringify(CALENDAR.result),
    },
    { id: "t-said", role: "assistant", content: RESULT_WORDS },
  ];
}

function draw(messages: Message[], threadId = "asking-thread") {
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <CopilotChatConfigurationProvider
          agentId="general-assistant"
          threadId={threadId}
        >
          <ChatTranscript busy={false} messages={messages} restoring={false} />
        </CopilotChatConfigurationProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/** The transcript under the app's router and design, as a conversation's page draws a task's result. */
function drawRouted(messages: Message[], redesign: boolean) {
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    redesign,
  );
  if (redesign) document.documentElement.dataset.redesign = "";
  else delete document.documentElement.dataset.redesign;
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => (
          <CopilotChatConfigurationProvider
            agentId="general-assistant"
            threadId="asking-thread"
          >
            <ChatTranscript
              mainChat
              messages={messages}
              restoring={false}
              threadId="asking-thread"
            />
          </CopilotChatConfigurationProvider>
        ),
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/channel/$channelId",
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/** Every app card in the transcript, once at least one is drawn. */
async function cardsDrawn(view: ReturnType<typeof render>) {
  return waitFor(() => {
    const found = view.container.querySelectorAll(
      '[data-slot="connector-cards"] figure',
    );
    if (found.length === 0) throw new Error("no app card");
    return [...found] as HTMLElement[];
  });
}

/** The card is the calendar's agenda of the asked day: three all-day entries, under Saturday. */
function isSaturdaysAgenda(card: HTMLElement) {
  expect(card.querySelectorAll("li a[href]")).toHaveLength(3);
  const days = card.querySelectorAll("section[aria-label]");
  expect(days).toHaveLength(1);
  expect(days[0]?.getAttribute("aria-label")).toBe(
    dayName(localDay("2027-01-02")),
  );
}

test("in the helper's own thread: the recorded all-calendars read draws the calendar card, on the day asked", async () => {
  const stored = taskThread();
  const messages: Message[] = [
    { id: "t-ask", role: "user", content: ASKED },
    {
      id: "t-calls",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "call_busy",
          type: "function",
          function: { name: FREE_BUSY.tool, arguments: CALENDAR_ARGS },
        },
        {
          id: "call_list",
          type: "function",
          function: { name: CALENDAR.tool, arguments: CALENDAR_ARGS },
        },
      ],
    },
    {
      id: "t-busy",
      role: "tool",
      toolCallId: "call_busy",
      content: String(stored[2]?.content),
    },
    {
      id: "t-list",
      role: "tool",
      toolCallId: "call_list",
      content: String(stored[3]?.content),
    },
    { id: "t-said", role: "assistant", content: RESULT_WORDS },
  ];
  const view = draw(messages, TASK_THREAD);
  const cards = await cardsDrawn(view);
  expect(cards).toHaveLength(1);
  isSaturdaysAgenda(cards[0] as HTMLElement);
});

test.each([
  ["the new design", true],
  ["today's design", false],
])(
  "in the conversation that asked, in %s: the task's calendar card is drawn with its result, above the words, once",
  async (_design, redesign) => {
    served.set(TASK_THREAD, taskThread());
    tasks.set(TASK_ID, {
      id: TASK_ID,
      botId: "general-assistant",
      conversationId: TASK_CONVERSATION,
      threadId: TASK_THREAD,
      originConversationId: "asking-conversation",
      title: "Check Saturday's calendar",
      why: null,
      origin: "delegated",
      suggestionId: null,
      sourceApp: null,
      sourceLink: null,
      status: "done",
      failure: null,
      failedAt: null,
      next: null,
      resolvedAt: "2027-01-02T08:40:00Z",
      createdAt: "2027-01-02T08:38:50Z",
      updatedAt: "2027-01-02T08:40:00Z",
    });
    const report = `${TASK_REPORT_PREFIX}result:${TASK_ID}:b0f786c4`;
    const messages: Message[] = [
      { id: "ask", role: "user", content: ASKED },
      {
        id: "hand",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call_delegate",
            type: "function",
            function: {
              name: DELEGATE_TOOL,
              arguments: JSON.stringify({ title: "Check Saturday's calendar" }),
            },
          },
        ],
      },
      {
        id: "handed",
        role: "tool",
        toolCallId: "call_delegate",
        content: JSON.stringify({
          taskId: TASK_ID,
          channelId: TASK_CONVERSATION,
          title: "Check Saturday's calendar",
          next: "Its result will be posted here.",
        }),
      },
      { id: "said", role: "assistant", content: "I've handed that on." },
      // A task that carried on reported twice: only its newest result draws the cards.
      {
        id: `${TASK_REPORT_PREFIX}result:${TASK_ID}:earlier`,
        role: "assistant",
        content: "A first look.",
      },
      { id: report, role: "assistant", content: RESULT_WORDS },
    ];
    const view = drawRouted(messages, redesign);
    const cards = await cardsDrawn(view);
    await settleReactWork();
    expect(
      view.container.querySelectorAll('[data-slot="connector-cards"] figure'),
    ).toHaveLength(1);
    const card = cards[0] as HTMLElement;
    isSaturdaysAgenda(card);
    const words = await view.findByText(RESULT_WORDS);
    expect(
      card.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  },
);

test("with the turn a subtask worked for: what its apps answered is drawn as their card", async () => {
  const subagentThread = "55569917-dab5-85b7-81b6-84d597211f6e";
  served.set(subagentThread, taskThread());
  const result = JSON.stringify(
    JSON.stringify({
      answer: RESULT_WORDS,
      threadId: subagentThread,
      steps: 2,
    }),
  );
  const messages: Message[] = [
    { id: "ask", role: "user", content: ASKED },
    {
      id: "calls",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "call_sub",
          type: "function",
          function: {
            name: SUBAGENT_TOOL,
            arguments: JSON.stringify({ task: "Read Saturday's calendar" }),
          },
        },
      ],
    },
    { id: "sub", role: "tool", toolCallId: "call_sub", content: result },
    { id: "said", role: "assistant", content: RESULT_WORDS },
  ];
  const view = draw(messages);
  const cards = await cardsDrawn(view);
  expect(cards).toHaveLength(1);
  isSaturdaysAgenda(cards[0] as HTMLElement);
});
