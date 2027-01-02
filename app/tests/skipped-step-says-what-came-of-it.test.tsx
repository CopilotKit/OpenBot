import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  ASK_AFTER_REFUSALS,
  DECLINED_BY_PERSON,
  SKIPPED_FOR_PERSON,
} from "@openbot/shared/approval-outcomes";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MotionGlobalConfig } from "motion/react";
import { ChannelChat } from "@/components/channels/channel-chat";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { forgetAgents } from "@/lib/copilot/kept-agents";
import { applyHint } from "@/lib/live/apply-hints";
import { queryClient } from "@/query-client";
import {
  approvalInboxResponse,
  conversationApprovalsPath,
  conversationApprovalsResponse,
} from "./approvals-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
import {
  ANNOUNCE_COMPONENTS_PATH,
  announcedResponse,
  botComponentsPath,
  botComponentsResponse,
} from "./components-api";
import { openEveryFold } from "./open-folds";
import { settleReactWork } from "./settle-react-work";

/**
 * A STEP SKIPPED FOR THE PERSON SAYS WHAT CAME OF IT, IN THEIR WORDS, AND AGAIN ONCE THEY ALLOW IT.
 *
 * FOUND ON STAGING (2 Jan 2027): a job's Bot asked to change its own instructions, nobody was there
 * to approve it, so the step was skipped and the job went on (the server answers the call with
 * `SKIPPED_FOR_PERSON`). The card read "Not changed" with the sentence written for the model ("Don't
 * try it another way. Carry on ..."), and after the person allowed it and the change was made, it
 * still read "Not changed", after a reload too.
 *
 * Driven as the app runs: the real chat and cards, and an agent at the HTTP boundary that knows
 * nothing about OpenBot, streaming plain AG-UI and keeping the thread a reload reads. The approval
 * record is served as the server serves it, and changes as the server announces it does.
 */

const NativeResponse = globalThis.Response;
const SINCE = "2027-01-02T09:00:00.000Z";
const SETTINGS_CALL = "call-instructions";
const APP_CALL = "call-slack";
const MODEL_ONLY = "Don't try it another way";
const PERSON_WORDS = "Skipped. It waits for your approval under Needs you.";

let bots = 0;
let bot = "";
let channel: AgentChannel;
let stored: Message[] = [];
let turns: ((input: RunAgentInput) => unknown[])[] = [];
/** The approvals the server holds for the conversation, as it serves them. */
let approvals: Record<string, unknown>[] = [];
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

/** Each kind of step a run can skip: a settings change drawn as its card, and an app's step. */
const STEPS = [
  {
    id: SETTINGS_CALL,
    name: "mcp__openbot-settings__update_my_bot",
    args: { instructions: "Answer in French." },
    action: {
      botId: "personal-assistant",
      toolRef: "openbot-settings/update_my_bot",
      effect: "write",
      scope: "openbot-settings",
      toolCallId: SETTINGS_CALL,
      args: { instructions: "Answer in French." },
      target: {
        change: {
          summary: "Change Your Bot's instructions",
          changes: [
            {
              label: "Instructions",
              before: "Answer in English.",
              after: "Answer in French.",
            },
          ],
        },
      },
    },
  },
  {
    id: APP_CALL,
    name: "mcp__composio-slack__SLACK_SEND_MESSAGE",
    args: { channel: "C0LAUNCH01", markdown_text: "The deck is ready" },
    action: {
      botId: "personal-assistant",
      toolRef: "composio-slack/SLACK_SEND_MESSAGE",
      effect: "write",
      scope: "composio-slack",
      toolCallId: APP_CALL,
      args: { channel: "C0LAUNCH01", markdown_text: "The deck is ready" },
      target: null,
    },
  },
] as const;

/** The step the run made, and the skip it was answered with, as the agent streams and keeps them. */
function skippingRun(answer: string) {
  return (input: RunAgentInput) => {
    stored = [
      ...stored,
      ...input.messages.filter(
        (message) => !stored.some((kept) => kept.id === message.id),
      ),
      {
        id: "step",
        role: "assistant",
        content: "",
        toolCalls: STEPS.map((step) => ({
          id: step.id,
          type: "function",
          function: { name: step.name, arguments: JSON.stringify(step.args) },
        })),
      },
      ...STEPS.map(
        (step) =>
          ({
            id: `result-${step.id}`,
            role: "tool",
            toolCallId: step.id,
            content: answer,
          }) as Message,
      ),
      {
        id: "report",
        role: "assistant",
        content: "I changed what I could. Two steps wait for your approval.",
      },
    ];
    return [
      ...STEPS.flatMap((step) => [
        {
          type: "TOOL_CALL_START",
          toolCallId: step.id,
          toolCallName: step.name,
          parentMessageId: "step",
        },
        {
          type: "TOOL_CALL_ARGS",
          toolCallId: step.id,
          delta: JSON.stringify(step.args),
        },
        { type: "TOOL_CALL_END", toolCallId: step.id },
      ]),
      ...STEPS.map((step) => ({
        type: "TOOL_CALL_RESULT",
        messageId: `result-${step.id}`,
        toolCallId: step.id,
        role: "tool",
        content: answer,
      })),
      {
        type: "TEXT_MESSAGE_START",
        messageId: "report",
        role: "assistant",
      },
      {
        type: "TEXT_MESSAGE_CONTENT",
        messageId: "report",
        delta: "I changed what I could. Two steps wait for your approval.",
      },
      { type: "TEXT_MESSAGE_END", messageId: "report" },
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ];
  };
}

/** Each step's approval, as the server serves it: waiting, or decided with what came of it. */
function approvalsAs(record: Record<string, unknown>) {
  approvals = STEPS.map((step) => ({
    id: `approval-${step.id}`,
    createdAt: SINCE,
    allowedDecisions: ["allow_once", "deny"],
    ...record,
    action: { ...step.action, threadId: channel.threadId },
  }));
}

const WAITING = { status: "pending" };
const CHANGED = {
  status: "completed",
  decision: "allow_once",
  decidedAt: SINCE,
  completedAt: SINCE,
  result: {},
};
const BROKE = {
  ...CHANGED,
  result: {
    error:
      "Not done: this action could not be carried out (Slack said the channel is archived). Check whether it happened before asking the person again.",
  },
};
const DECLINED = {
  status: "completed",
  decision: "deny",
  decidedAt: SINCE,
  completedAt: SINCE,
  result: { error: DECLINED_BY_PERSON },
};

beforeAll(() => {
  // happy-dom runs no animation, so a card leaving would never go.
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
        const turn = turns.shift();
        return sse([
          { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
          ...(turn?.(body) ?? [
            {
              type: "RUN_FINISHED",
              threadId: body.threadId,
              runId: body.runId,
            },
          ]),
        ]);
      }
      if (/\/threads\/[^/]+\/messages$/.test(path))
        return NativeResponse.json({ messages: stored });
      if (path === conversationApprovalsPath(channel.threadId))
        return conversationApprovalsResponse(approvals);
      const inbox = approvalInboxResponse(path, {
        enabled: true,
        requests: approvals,
      });
      if (inbox) return inbox;
      const listed = answerBotsList(url, init, { visible: [] });
      if (listed) return listed;
      if (path === botGrantsPath(bot)) return botGrantsResponse();
      if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
        return new NativeResponse(null, { status: 204 });
      if (path === ANNOUNCE_COMPONENTS_PATH) return announcedResponse();
      if (path === botComponentsPath(bot)) return botComponentsResponse([]);
      return NativeResponse.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: () => undefined },
  );
});

beforeEach(() => {
  cleanup();
  forgetAgents();
  forgetOpenedLines();
  bots += 1;
  bot = `skipping-bot-${bots}`;
  channel = {
    id: `skipping-channel-${bots}`,
    name: "Skipped step",
    agentIds: [bot],
    threadId: `skipping-thread-${bots}`,
    active: true,
    lastMessageAt: SINCE,
  };
  stored = [];
  turns = [];
  approvals = [];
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
});
afterEach(() => {
  cleanup();
  forgetAgents();
});
afterAll(async () => {
  await settleReactWork();
  MotionGlobalConfig.skipAnimations = false;
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalSocket;
  GlobalRegistrator.unregister();
});

function open() {
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ActiveBotProvider>
          <ChannelChat channel={channel} runtimeAgentId={bot} />
        </ActiveBotProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
type View = ReturnType<typeof open>;

/** The page closed and opened again: nothing but the thread and the server's records is left. */
function reopen(): View {
  cleanup();
  forgetAgents();
  forgetOpenedLines();
  queryClient.removeQueries({ queryKey: ["approvals"] });
  return open();
}

async function ask(view: View) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    "Tidy my Bot and tell the team",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(
    "I changed what I could. Two steps wait for your approval.",
  );
}

/** The settings card the change is drawn as. */
function card(view: View): HTMLElement | null {
  return view.container.querySelector<HTMLElement>("[data-settings-card]");
}

/** Everything the conversation shows, every fold opened as a person opens it. */
function shown(view: View): string {
  openEveryFold(view.container);
  return view.container.textContent ?? "";
}

/** The server finished the approvals and said so, as its `approvals` hint does. */
async function serverSays(record: Record<string, unknown>) {
  approvalsAs(record);
  await act(async () => {
    applyHint(queryClient, { changed: ["approvals"] });
  });
}

/** The card settles on `state` and the conversation on what `says` says, live and after a reload. */
async function settles(
  view: View,
  state: string,
  says: (text: string) => void,
): Promise<View> {
  await waitFor(() => expect(card(view)?.dataset.state).toBe(state), {
    timeout: 5_000,
  });
  await waitFor(() => says(shown(view)), { timeout: 5_000 });
  const again = reopen();
  await waitFor(() => expect(card(again)?.dataset.state).toBe(state), {
    timeout: 5_000,
  });
  await waitFor(() => says(shown(again)), { timeout: 5_000 });
  return again;
}

for (const [how, answer] of [
  ["as it is", SKIPPED_FOR_PERSON],
  // After several refusals the server adds a paragraph for the Bot; the step still waits.
  ["with a paragraph for the Bot after it", `${SKIPPED_FOR_PERSON}\n\n${ASK_AFTER_REFUSALS}`],
] as const)
  test(`a skipped step waits in the person's words, never the Bot's, and says it waits (${how})`, async () => {
    // Nobody's approval read yet: somebody who wasn't asked, or the moment before it loads.
    turns = [skippingRun(answer)];
    const view = open();
    await ask(view);
    await settles(view, "waiting", (text) => {
      expect(text).not.toContain(MODEL_ONLY);
      expect(text).not.toContain("Not changed");
      expect(text).toContain(PERSON_WORDS);
      // The app's step says it isn't done yet, never that it was sent.
      expect(text).toContain("not done yet");
    });
  }, 30_000);

test("once allowed and done, the skipped change reads changed, with what changed, live and after a reload", async () => {
  turns = [skippingRun(SKIPPED_FOR_PERSON)];
  approvalsAs(WAITING);
  const view = open();
  await ask(view);
  await waitFor(() => expect(shown(view)).not.toContain(MODEL_ONLY));
  await serverSays(CHANGED);
  const after = await settles(view, "done", (text) => {
    expect(text).not.toContain(MODEL_ONLY);
    expect(text).not.toContain(PERSON_WORDS);
    expect(text).not.toContain("not done yet");
    expect(text).toContain("Allowed once:");
  });
  // The change itself, before and after, as the approval showed it.
  const rows = card(after)?.querySelector('[data-setting="Instructions"]');
  expect(rows?.querySelector('[data-value="after"]')?.textContent).toBe(
    "Answer in French.",
  );
}, 30_000);

test("once allowed, a skipped step that broke says it didn't work and why", async () => {
  turns = [skippingRun(SKIPPED_FOR_PERSON)];
  approvalsAs(WAITING);
  const view = open();
  await ask(view);
  await serverSays(BROKE);
  await settles(view, "failed", (text) => {
    expect(text).not.toContain(MODEL_ONLY);
    expect(text).not.toContain(PERSON_WORDS);
    expect(text).toContain("Slack said the channel is archived");
  });
}, 30_000);

test("a skipped step the person declined says so", async () => {
  turns = [skippingRun(SKIPPED_FOR_PERSON)];
  approvalsAs(WAITING);
  const view = open();
  await ask(view);
  await serverSays(DECLINED);
  await settles(view, "refused", (text) => {
    expect(text).not.toContain(MODEL_ONLY);
    expect(text).not.toContain(PERSON_WORDS);
    expect(text).toContain("You declined it.");
  });
}, 30_000);
