import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { OPENBOT_WAITING_METADATA } from "@openbot/shared/waiting";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { z } from "zod";
import { ChannelChat } from "@/components/channels/channel-chat";
import { type AgentChannel, channelKeys } from "@/lib/channels/queries";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import { settleReactWork } from "./settle-react-work";

/**
 * The card for a wait a Bot raised itself (a harness asking before it runs one of its own tools),
 * answered by the person in the browser.
 *
 * Found in review, each with the conversation left stuck: the Bot's wait replayed beside one of
 * OpenBot's own, where Allow sent nothing; a wait whose time was over, which neither button could
 * answer; and an answer whose run failed, which looked like one that went.
 *
 * The real provider, ChannelChat and the real AG-UI agent; only the HTTP boundary is synthetic.
 */

const NativeResponse = globalThis.Response;
const channel: AgentChannel = {
  id: "waiting-channel",
  name: "Reply to Sam about the spec",
  agentIds: ["waiting-bot"],
  threadId: "waiting-thread",
  active: true,
  lastMessageAt: "2026-10-31T05:51:00.000Z",
};
const ask = {
  id: "ask",
  role: "user",
  content: "Reply to Sam about the spec",
} satisfies Message;
const call = {
  id: "asked-to-send",
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id: "call-shell",
      type: "function",
      function: { name: "shell", arguments: '{"command":"ls"}' },
    },
    {
      id: "call-send",
      type: "function",
      function: {
        name: "mcp__notion__notion-create-comment",
        arguments: '{"text":"Friday works."}',
      },
    },
  ],
} satisfies Message;

/** What the replayed run ended on. */
let interrupts: Record<string, unknown>[];
/** What the runtime answers a run with, when it is not the run's events. */
let runStatus: number | null;
let runRequests: RunAgentInput[] = [];
let runEvents: (input: RunAgentInput) => unknown[];
const ActivitySchema = z.object({
  botId: z.string().nullable(),
  text: z.string(),
});
let activity: z.infer<typeof ActivitySchema>[] = [];
/** Each time the conversation said a turn started or ended, in order. */
let busy: boolean[] = [];
let originalFetch: typeof fetch;

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

beforeAll(() => {
  GlobalRegistrator.register();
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
      if (url.pathname === botGrantsPath("waiting-bot"))
        return botGrantsResponse();
      // What the Bot's runs are offered is read from these, as the server answers them.
      if (url.pathname === botPath("waiting-bot"))
        return NativeResponse.json({
          bot: { id: "waiting-bot", visibility: "public", canManage: true },
        });
      if (url.pathname === botComponentsPath("waiting-bot"))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: {
            "waiting-bot": { description: "Fixture", capabilities: {} },
          },
          mode: "sse",
          telemetryDisabled: true,
        });
      // The conversation's last run, replayed: it asked to send and stopped for the person.
      if (url.pathname.endsWith("/connect"))
        return sse([
          { type: "RUN_STARTED", threadId: channel.threadId, runId: "task" },
          { type: "MESSAGES_SNAPSHOT", messages: [ask, call] },
          {
            type: "RUN_FINISHED",
            threadId: channel.threadId,
            runId: "task",
            outcome: { type: "interrupt", interrupts },
          },
        ]);
      if (url.pathname.endsWith("/run")) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        const body = RunAgentInputSchema.parse(await request.json());
        runRequests.push(body);
        if (runStatus !== null)
          return new NativeResponse("unavailable", { status: runStatus });
        return sse(runEvents(body));
      }
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/activity$/.test(
          url.pathname,
        )
      ) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        activity.push(ActivitySchema.parse(await request.json()));
        return new NativeResponse(null, { status: 204 });
      }
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/signal-busy$/.test(
          url.pathname,
        )
      ) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        busy.push(
          z.object({ busy: z.boolean() }).parse(await request.json()).busy,
        );
        return new NativeResponse(null, { status: 204 });
      }
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/voice-sessions$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: [ask, call] });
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
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function mounting() {
  runRequests = [];
  runStatus = null;
  activity = [];
  busy = [];
  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];
  queryClient.setQueryData(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: "Waiting for your approval.",
            lastMessageAgentId: "waiting-bot",
            createdAt: "2026-10-31T05:50:00.000Z",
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
        <ChannelChat channel={channel} runtimeAgentId="waiting-bot" />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/** What a harness sends when it asks before running one of its own tools. */
const fromTheBot = {
  id: "bot-wait",
  reason: "tool_call",
  toolCallId: "call-shell",
  message: 'Approve "shell"?',
  responseSchema: {
    type: "object",
    properties: { approved: { type: "boolean" } },
    required: ["approved"],
  },
};
/** A wait OpenBot holds itself, decided on its own card and carried on by the server. */
const fromTheServer = {
  id: "call-send",
  reason: "human_input",
  message: "This action is waiting for your approval.",
  metadata: {
    [OPENBOT_WAITING_METADATA]: {
      kind: "approval",
      approvalId: "approval-1",
      requestId: "approval-1",
    },
  },
};

function replying(text: string) {
  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "TEXT_MESSAGE_START", messageId: "went-on", role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "went-on", delta: text },
    { type: "TEXT_MESSAGE_END", messageId: "went-on" },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];
}

async function press(view: ReturnType<typeof render>, name: string) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await view.findByRole("button", { name }));
}

test("Allow goes out though the replayed run also ended on a wait of OpenBot's own", async () => {
  interrupts = [fromTheBot, fromTheServer];
  const view = mounting();
  replying("Listed the files.");

  await press(view, "Allow");

  await waitFor(() => expect(runRequests).toHaveLength(1));
  // Only the Bot's wait is answered from here: OpenBot's decision stays on its server path.
  expect(runRequests[0]?.resume).toEqual([
    {
      interruptId: "bot-wait",
      status: "resolved",
      payload: { approved: true },
    },
  ]);
});

test("what the Bot says after the answer reaches the roster, as a turn that started and ended once", async () => {
  interrupts = [fromTheBot];
  const view = mounting();
  replying("Listed the files.");

  await press(view, "Don't allow");

  await waitFor(() =>
    expect(activity.at(-1)).toEqual({
      botId: "waiting-bot",
      text: "Listed the files.",
    }),
  );
  expect(runRequests[0]?.resume).toEqual([
    {
      interruptId: "bot-wait",
      status: "resolved",
      payload: { approved: false },
    },
  ]);
  await waitFor(() => expect(busy).toEqual([true, false]));
});

test("a wait whose time is over can be let go, so the conversation goes on", async () => {
  interrupts = [{ ...fromTheBot, expiresAt: "2020-01-01T00:00:00.000Z" }];
  const view = mounting();

  await press(view, "Continue without it");

  await waitFor(() => expect(runRequests).toHaveLength(1));
  expect(runRequests[0]?.resume).toEqual([
    { interruptId: "bot-wait", status: "cancelled" },
  ]);
  // No decision is offered on what the Bot no longer takes one for.
  expect(view.queryByRole("button", { name: "Allow" })).toBe(null);
});

test("an answer whose run fails says so, and the card is still there to try again", async () => {
  interrupts = [fromTheBot];
  const view = mounting();
  runStatus = 503;

  await press(view, "Allow");

  await waitFor(() => expect(runRequests).toHaveLength(1));
  await waitFor(() =>
    expect(view.container.querySelector('[role="alert"]')).not.toBe(null),
  );
  await view.findByRole("button", { name: "Allow" });
  await waitFor(() => expect(busy).toEqual([true, false]));
});

test("a wait whose time is over leaves the decision on the one still open", async () => {
  interrupts = [
    { ...fromTheBot, expiresAt: "2020-01-01T00:00:00.000Z" },
    { ...fromTheBot, id: "bot-wait-open", toolCallId: "call-send" },
  ];
  const view = mounting();
  replying("Sent the comment.");

  await press(view, "Allow");

  await waitFor(() => expect(runRequests).toHaveLength(1));
  // The one the Bot no longer takes is let go in the same answer, as the agent requires.
  expect(runRequests[0]?.resume).toEqual([
    { interruptId: "bot-wait", status: "cancelled" },
    {
      interruptId: "bot-wait-open",
      status: "resolved",
      payload: { approved: true },
    },
  ]);
});

test("an answer refused because the last turn is still finishing says so, and goes once it is free", async () => {
  interrupts = [fromTheBot];
  const view = mounting();
  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    {
      type: "RUN_ERROR",
      message: "Thread already running",
      code: "THREAD_ALREADY_RUNNING",
    },
  ];

  await press(view, "Allow");

  await waitFor(() =>
    expect(
      view.container.querySelector('[data-bot-approval] [role="alert"]')
        ?.textContent,
    ).toBe("The Bot is still finishing its last reply. Try again in a moment."),
  );
  expect(runRequests).toHaveLength(1);

  replying("Listed the files.");
  await press(view, "Allow");

  await waitFor(() => expect(runRequests).toHaveLength(2));
  expect(runRequests[1]?.resume).toEqual(runRequests[0]?.resume);
  // Said as any turn's reply, so the refusal left nothing behind that held it back.
  await waitFor(() =>
    expect(activity.at(-1)).toEqual({
      botId: "waiting-bot",
      text: "Listed the files.",
    }),
  );
});
