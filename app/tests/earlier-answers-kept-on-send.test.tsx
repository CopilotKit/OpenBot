import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import type { ApprovalQueueData, ApprovalSettingsData } from "@/lib/approvals";
import { type AgentChannel, channelKeys } from "@/lib/channels/queries";
import { UNANSWERED } from "@/lib/copilot/repair-history";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { approvalBody, approvalInboxResponse } from "./approvals-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import { settleReactWork } from "./settle-react-work";

/**
 * WHAT THE NEXT MESSAGE SENDS BEGINS WITH THE WHOLE OF WHAT THE LAST ONE SENT, BYTE FOR BYTE.
 *
 * A step waited on the person's card and the person wrote something else, so the step's call went
 * out answered "no result came back". The step was decided afterwards, and what came of it was known
 * to the page. The page used to swap that answer for the outcome in what the next message sent. A
 * model provider caches a request by its start, matched exactly, so the swap made the whole
 * conversation from that step on new again: read uncached on that message, and on every one after.
 *
 * Now an answer already sent is never rewritten, the way Claude Code keeps its conversation
 * append-only and tells its model of anything decided since in a note at the end. The server adds
 * that note after the last message, naming the step's call and its outcome, for every Bot; what
 * this page must do is keep the call and the words it was answered with exactly where they were, so
 * the note's call id names a call the Bot was sent.
 *
 * Both ways a step comes to be decided after the conversation went on: decided elsewhere and never
 * carried on (`left`), and allowed here, carried on by the server, and left. For OpenBot's built-in
 * Bot, whose run streams only what it adds, and for a stock AG-UI agent, which knows nothing of
 * OpenBot and hands back the whole conversation as a snapshot every run.
 *
 * The real provider, ChannelChat and the real AG-UI agent, sending through the message box; only
 * the HTTP boundary is synthetic.
 */

const NativeResponse = globalThis.Response;
const ask = {
  id: "ask",
  role: "user",
  content: "Send each organizer a DM with their meeting's decisions.",
} satisfies Message;
const send = {
  id: "sending",
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id: "call-dm",
      type: "function",
      function: {
        name: "SLACK_SEND_DIRECT_MESSAGE",
        arguments: '{"to":"@ana","text":"Decisions from Monday"}',
      },
    },
  ],
} satisfies Message;
/** What came of the DM, as the server keeps it on the request. */
const LEFT_ANSWER = 'Ran: the app made this change. It answered: {"ok":true}';
const LEFT_DONE =
  "Done: send direct message on Slack. OpenBot couldn't carry on the conversation after that, so nothing else was done. Send a message to continue.";

type Bot = {
  id: string;
  /** Whether its run hands back the whole conversation (a stock AG-UI agent) or only its reply. */
  snapshots: boolean;
};
const BOTS: Record<string, Bot> = {
  "OpenBot's built-in Bot": { id: "messenger-bot", snapshots: false },
  "a stock AG-UI agent": { id: "stock-bot", snapshots: true },
};

let bot: Bot = BOTS["OpenBot's built-in Bot"] as Bot;
let status: "pending" | "approved" | "consumed" | "completed";
let decidedAt: string | null;
let left:
  | { done: boolean; message: string; answer: string; kind?: string }
  | undefined;
let runs: RunAgentInput[] = [];
let originalFetch: typeof fetch;

const channelOf = (id: string): AgentChannel => ({
  id: `${id}-channel`,
  name: "Meeting follow-ups",
  agentIds: [id],
  threadId: `${id}-thread`,
  active: true,
  lastMessageAt: "2026-12-02T05:13:00.000Z",
});

function inbox(): ApprovalQueueData & Partial<ApprovalSettingsData> {
  return {
    enabled: true,
    requests: [
      {
        id: "approval-dm",
        status,
        createdAt: "2026-12-02T05:15:00.000Z",
        decidedAt,
        ...(status === "pending" ? {} : { decision: "allow_once" }),
        ...(left ? { left } : {}),
        action: {
          botId: bot.id,
          toolRef: "composio-slack/SLACK_SEND_DIRECT_MESSAGE",
          effect: "write",
          scope: "composio-slack",
          threadId: channelOf(bot.id).threadId,
          toolCallId: "call-dm",
          args: { to: "@ana", text: "Decisions from Monday" },
          target: {},
          policy: {
            behaviour: "ask",
            source: "default",
            reason: "This sends a message as you.",
          },
        },
      },
    ],
    rules: [],
    teamRules: [],
    questions: [],
  } as unknown as ApprovalQueueData & Partial<ApprovalSettingsData>;
}

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** What the runtime streams back for a run: the Bot's reply, and for a stock agent its snapshot. */
function answered(body: RunAgentInput) {
  const reply = `Noted (${runs.length}).`;
  const id = `reply-${body.runId}`;
  return sse([
    { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
    ...(bot.snapshots
      ? [
          {
            type: "MESSAGES_SNAPSHOT",
            messages: [
              ...body.messages,
              { id, role: "assistant", content: reply },
            ],
          },
        ]
      : [
          { type: "TEXT_MESSAGE_START", messageId: id, role: "assistant" },
          { type: "TEXT_MESSAGE_CONTENT", messageId: id, delta: reply },
          { type: "TEXT_MESSAGE_END", messageId: id },
        ]),
    { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
  ]);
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
      {
        const approvals = approvalInboxResponse(url.pathname, inbox());
        if (approvals) return approvals;
      }
      if (
        url.pathname ===
        "/api/v2/organizations/default/people/me/approvals/approval-dm/decide"
      ) {
        const { decision } = (await request.json()) as { decision: string };
        // As the server does: decided, and handed to the loop that carries the conversation on.
        status = "approved";
        decidedAt = new Date().toISOString();
        return NativeResponse.json(
          approvalBody({ ...inbox().requests[0], decision }),
        );
      }
      const bots = answerBotsList(url, init, { visible: [] });
      if (bots) return bots;
      if (url.pathname === botGrantsPath(bot.id)) return botGrantsResponse();
      if (url.pathname === botPath(bot.id))
        return NativeResponse.json({
          bot: { id: bot.id, visibility: "public", canManage: true },
        });
      if (url.pathname === botComponentsPath(bot.id))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [bot.id]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      // Nothing running on the thread: the conversation is drawn from its history.
      if (url.pathname.endsWith("/connect"))
        return new NativeResponse(null, { status: 204 });
      if (url.pathname.endsWith(`/agent/${bot.id}/run`)) {
        const body = RunAgentInputSchema.parse(await request.json());
        runs.push(body);
        return answered(body);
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
      // The thread as the platform holds it: the step the run stopped on, nothing answering it.
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: [ask, send] });
      throw new Error(
        `Unexpected fixture request: ${request.method} ${url.pathname}`,
      );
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
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function mounting(which: Bot) {
  bot = which;
  status = "pending";
  decidedAt = null;
  left = undefined;
  runs = [];
  const channel = channelOf(which.id);
  queryClient.setQueryData(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: "Waiting for your approval.",
            lastMessageAgentId: which.id,
            createdAt: "2026-12-02T05:12:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat channel={channel} runtimeAgentId={which.id} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return {
    view,
    user: userEvent.setup({ document: view.container.ownerDocument }),
  };
}

/** The person types in the message box and sends; resolves once the Bot's reply is drawn. */
async function says(
  { view, user }: ReturnType<typeof mounting>,
  words: string,
) {
  const before = runs.length;
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, words);
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(runs).toHaveLength(before + 1));
  expect(await view.findByText(`Noted (${before + 1}).`)).toBeTruthy();
  return runs[before] as RunAgentInput;
}

/** The server has the step's outcome now: done, and the conversation not carried on after it. */
async function decidedAndLeft() {
  status = "completed";
  decidedAt ??= new Date().toISOString();
  left = { done: true, message: LEFT_DONE, answer: LEFT_ANSWER };
  await act(() => queryClient.invalidateQueries({ queryKey: ["approvals"] }));
}

/**
 * The later request begins with every message of the earlier one, each the same bytes, and adds
 * after them only.
 */
function expectSameStart(earlier: RunAgentInput, later: RunAgentInput) {
  expect(later.messages.length).toBeGreaterThan(earlier.messages.length);
  expect(
    later.messages
      .slice(0, earlier.messages.length)
      .map((message) => JSON.stringify(message)),
  ).toEqual(earlier.messages.map((message) => JSON.stringify(message)));
}

/** The step's call, and the one answer sent for it, right after it. */
function stepAnswered(run: RunAgentInput) {
  const call = run.messages.findIndex(
    (message) =>
      message.role === "assistant" &&
      message.toolCalls?.some((each) => each.id === "call-dm"),
  );
  expect(call).toBeGreaterThanOrEqual(0);
  const answers = run.messages.filter(
    (message) => message.role === "tool" && message.toolCallId === "call-dm",
  );
  expect(answers).toHaveLength(1);
  expect(run.messages[call + 1]).toBe(answers[0] as Message);
  return answers[0]?.content;
}

for (const [kind, which] of Object.entries(BOTS)) {
  test(`${kind}: a step decided elsewhere and left keeps the answer already sent, byte for byte, on the next message`, async () => {
    const chat = mounting(which);
    await chat.view.findByRole("button", { name: "Allow once" });

    // The person writes instead of answering the card: the step goes out with no result.
    const first = await says(chat, "Also tidy the agenda.");
    expect(stepAnswered(first)).toBe(UNANSWERED);

    // Decided on their phone; the DM went out and nothing carried the conversation on.
    await decidedAndLeft();
    await chat.view.findByText(LEFT_DONE);

    const next = await says(chat, "Thanks.");
    expectSameStart(first, next);
    // The answer it was sent stays; what came of it reaches the Bot in the server's note, by call.
    expect(stepAnswered(next)).toBe(UNANSWERED);
    expect(JSON.stringify(next.messages)).not.toContain(
      "the app made this change",
    );

    // And again: nothing decided since, the start only added to.
    expectSameStart(next, await says(chat, "And the subject line?"));
  }, 30_000);

  test(`${kind}: a step allowed here after the conversation went on, carried on and left, keeps the answer already sent`, async () => {
    const chat = mounting(which);
    const first = await says(chat, "Also tidy the agenda.");
    expect(stepAnswered(first)).toBe(UNANSWERED);

    // The person allows it on its card now: the server carries it on.
    await chat.user.click(
      await chat.view.findByRole("button", { name: "Allow once" }),
    );
    await waitFor(() => expect(status).toBe("approved"));
    await decidedAndLeft();
    await chat.view.findByText(LEFT_DONE);

    const next = await says(chat, "Thanks.");
    expectSameStart(first, next);
    expect(stepAnswered(next)).toBe(UNANSWERED);
  }, 30_000);

  /*
   * A call that was never answered in anything sent is answered with what came of it, right after
   * the call: nothing before it changes, and the Bot is not told a DM that went out never ran.
   */
  test(`${kind}: a step left before anything was sent after it is answered with what came of it`, async () => {
    const chat = mounting(which);
    await chat.view.findByRole("button", { name: "Allow once" });
    await decidedAndLeft();
    await chat.view.findByText(LEFT_DONE);

    const first = await says(chat, "Thanks.");
    expect(stepAnswered(first)).toBe(LEFT_ANSWER);
    expectSameStart(first, await says(chat, "And the subject line?"));
  }, 30_000);
}
