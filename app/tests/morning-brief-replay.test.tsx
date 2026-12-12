import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import { ChannelChat } from "@/components/channels/channel-chat";
import type { MorningBrief } from "@/lib/api/generated/model";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { forgetAgents } from "@/lib/copilot/kept-agents";
import {
  MORNING_BRIEF_TOOL,
  MorningBriefTool,
} from "@/lib/copilot/morning-brief-tool";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";

/**
 * THE MORNING BRIEF IS ITS CARD WHEN ITS CONVERSATION IS OPENED AGAIN, NEVER A STEP OR A JSON BLOCK.
 *
 * Found in dogfooding (11 Dec 2026): the Chief of Staff's "Here's your morning brief." was followed
 * by a step, "Openbot morning brief", that opened to a JSON block of the brief's id, summary and
 * counts. The server records the brief in the conversation as one call, `openbot_morning_brief`, its
 * arguments `{ briefId }` and its answer `{ brief, summary, counts }`, and the card is drawn from that
 * call on every reload and every device.
 *
 * The conversation is opened as a reload opens it: the thread's stored messages, played at the HTTP
 * boundary as the server answers them; everything above is the real provider, the real ChannelChat
 * and transcript, and the card as the app registers it. The card is found by its role and name, a
 * region called Morning brief.
 */

type ChannelCache = InfiniteData<ChannelPage>;
const NativeResponse = globalThis.Response;
const CHIEF = "chief-of-staff";
const channel: AgentChannel = {
  id: "channel_cos",
  name: "Chief of Staff",
  agentIds: [CHIEF],
  threadId: "cos-thread",
  active: true,
  lastMessageAt: "2026-12-11T16:00:00.000Z",
};
const BRIEF_ID = "fc4432df-64b9-4a66-a2fa-d8506f1b71f6";
const SUMMARY =
  "One decision on the Acme renewal, and Support is on the refunds.";
const COUNTS = { needsYou: 1, beingHandled: 1, done: 0, now: 1 };
const CALL_ID = "call_brief_0";

const SALES = { id: "sales", name: "Sales", avatarSeed: null, role: "holder" };

const BRIEF: MorningBrief = {
  id: BRIEF_ID,
  botId: CHIEF,
  conversationId: channel.id,
  localDate: "2026-12-11",
  summary: SUMMARY,
  counts: COUNTS,
  needsYou: [
    {
      entryId: "approval:1",
      title: "Send the Acme renewal",
      speed: "now",
      bots: [SALES],
      firstStep: null,
      current: {
        kind: "approval",
        sourceId: "approval:1",
        state: "needs_you",
        speed: "now",
        rank: 1,
        title: "Send the Acme renewal",
        detail: null,
        ask: "Approval",
        bots: [SALES],
        taskId: null,
        conversationId: "conv_sales",
        link: null,
        sourceApp: null,
        waitingOn: null,
        looksDone: null,
        returnedAt: null,
        raisedAt: "2026-12-11T15:00:00Z",
        updatedAt: "2026-12-11T15:00:00Z",
        doneAt: null,
        id: "approval:1",
      },
    },
  ],
  beingHandled: [],
  createdAt: "2026-12-11T16:00:00.000Z",
};

/** The brief as the server says it in the conversation: its line, and the one call with its answer. */
function briefThread(name: string, args: unknown): Message[] {
  return [
    {
      id: `answer:${CHIEF}:run-1`,
      role: "assistant",
      content: "Here's your morning brief.",
      toolCalls: [
        {
          id: CALL_ID,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    },
    {
      id: `${CALL_ID}:result`,
      role: "tool",
      toolCallId: CALL_ID,
      content: JSON.stringify({
        brief: BRIEF_ID,
        summary: SUMMARY,
        counts: COUNTS,
      }),
    },
  ];
}

function frames(events: unknown[]) {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
}

let originalFetch: typeof fetch;
let replay: unknown[] = [];
let history: Message[] = [];
/** The brief as this OpenBot holds it now, or null when it holds none by that id. */
let held: MorningBrief | null = BRIEF;

function opened(stored: Message[]) {
  const run = { threadId: channel.threadId, runId: "run-1" };
  replay = [
    { type: "RUN_STARTED", ...run, input: { ...run, messages: [] } },
    { type: "MESSAGES_SNAPSHOT", messages: stored },
    { type: "RUN_FINISHED", ...run },
  ];
  history = stored;
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], _init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const bots = answerBotsList(url, _init, { visible: [] });
      if (bots) return bots;
      if (url.pathname === botGrantsPath(CHIEF)) return botGrantsResponse();
      if (url.pathname === botPath(CHIEF))
        return NativeResponse.json({
          bot: { id: CHIEF, visibility: "private", canManage: true },
        });
      if (url.pathname === botComponentsPath(CHIEF))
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
      if (url.pathname.includes("/people/me/morning-briefs/"))
        return held && url.pathname.endsWith(`/${held.id}`)
          ? NativeResponse.json(held)
          : NativeResponse.json(
              {
                type: "about:blank",
                title: "Not found",
                status: 404,
                code: "NOT_FOUND",
              },
              {
                status: 404,
                headers: { "content-type": "application/problem+json" },
              },
            );
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [CHIEF]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect"))
        return new NativeResponse(frames(replay), {
          headers: { "content-type": "text/event-stream" },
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
        return NativeResponse.json({ messages: history });
      return NativeResponse.json({ error: "not served" }, { status: 404 });
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
beforeEach(() => {
  queryClient.clear();
  held = BRIEF;
});
afterEach(() => {
  cleanup();
  forgetAgents();
  queryClient.clear();
  replay = [];
  history = [];
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The Chief of Staff's conversation, opened as a reload opens it, in the app's router. */
async function conversation() {
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: "2026-12-11T08:00:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
          <MorningBriefTool />
          <ChannelChat channel={channel} runtimeAgentId={CHIEF} />
        </CopilotKitProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** The brief's card, by its role and name. */
async function briefCard(view: ReturnType<typeof render>) {
  return view.findByRole(
    "region",
    { name: "Morning brief" },
    { timeout: 5_000 },
  );
}

/** Nothing on the page reads as JSON: no code block, and none of the answer's keys in quotes. */
function noJson(view: ReturnType<typeof render>) {
  const text = view.container.textContent ?? "";
  expect(text).not.toContain('"summary"');
  expect(text).not.toContain('"counts"');
  expect(text).not.toContain(BRIEF_ID);
  expect(
    [...view.container.querySelectorAll("pre, code")].filter((block) =>
      (block.textContent ?? "").includes("{"),
    ),
  ).toEqual([]);
}

test("a brief opened again is its card, with what needs you, never a step or JSON", async () => {
  opened(briefThread(MORNING_BRIEF_TOOL, { briefId: BRIEF_ID }));
  const view = await conversation();
  const card = await briefCard(view);
  await waitFor(() => expect(card.getAttribute("data-state")).toBe("posted"));
  expect(within(card).getByText(SUMMARY)).toBeTruthy();
  expect(within(card).getByRole("region", { name: "Needs you" })).toBeTruthy();
  expect(view.getByText("Here's your morning brief.")).toBeTruthy();
  // The reply's actions come once, under the card that ends it, not between the line and the card.
  const actions = view.container.querySelectorAll("[data-reply-actions]");
  expect(actions).toHaveLength(1);
  expect(
    card.compareDocumentPosition(actions[0] as Node) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  noJson(view);
});

test("a brief this OpenBot no longer holds is still its card, drawn from what was said with it", async () => {
  held = null;
  opened(briefThread(MORNING_BRIEF_TOOL, { briefId: BRIEF_ID }));
  const view = await conversation();
  await briefCard(view);
  // Asked for, not found here, and drawn from what was said with it.
  const card = await waitFor(() => {
    const drawn = view.getByRole("region", { name: "Morning brief" });
    expect(drawn.getAttribute("data-state")).toBe("recorded");
    return drawn;
  });
  expect(within(card).getByText(SUMMARY)).toBeTruthy();
  // How many were in each part when it was posted, and Open Tasks to where each is now.
  const needsYou = within(card).getByText("Needs you").closest("div");
  expect(needsYou?.textContent).toContain("1");
  expect(
    within(card)
      .getByRole("button", { name: "Open Tasks" })
      .getAttribute("href"),
  ).toBe("/chief-of-staff/tasks");
  noJson(view);
});

test("a brief whose call came without its id is still its card, named by its answer", async () => {
  opened(briefThread(MORNING_BRIEF_TOOL, {}));
  const view = await conversation();
  const card = await briefCard(view);
  await waitFor(() => expect(card.getAttribute("data-state")).toBe("posted"));
  expect(card.getAttribute("data-morning-brief")).toBe(BRIEF_ID);
  noJson(view);
});

test("a card OpenBot says that this app has no card for is a named step, never JSON", async () => {
  // A newer OpenBot's card reaching an older app: its line, named without OpenBot's namespace.
  opened(briefThread("openbot_weekly_review", { reviewId: BRIEF_ID }));
  const view = await conversation();
  await view.findByText("Weekly review", undefined, { timeout: 5_000 });
  expect(view.queryByText(/Openbot/)).toBeNull();
  // Opened, it reads in words.
  const line = view.getByText("Weekly review").closest("details");
  if (line) line.open = true;
  await waitFor(() =>
    expect(view.container.textContent).toContain(`Summary: ${SUMMARY}`),
  );
  noJson(view);
});
