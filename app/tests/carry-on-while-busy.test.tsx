import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import type { ApprovalQueueData, ApprovalSettingsData } from "@/lib/approvals";
import { type AgentChannel, channelKeys } from "@/lib/channels/queries";
import { TURN_INTERRUPTED } from "@/lib/copilot/stopped-turn";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { approvalBody, approvalInboxResponse } from "./approvals-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Carry on, pressed while the Bot still has the turn, waits for the turn and is sent once.
 *
 * FOUND ON OPENBOT CLOUD (Travis, dogfooding): a turn said it had stopped, with Carry on, while the
 * server was still carrying it on. Carry on sends a message as the person, and a message is refused
 * while the Bot has the turn; the refusal was dropped, so the press did nothing: no message, no run,
 * nothing on screen. Pressed then, it is parked as a message typed then is, drawn as queued, and
 * sent once the turn is over, exactly once.
 *
 * Here the Bot has the turn because the server is carrying the conversation on after the person
 * allowed a step: the turn had been interrupted while it waited on that approval, and its notice is
 * still up. The real provider, ChannelChat and the real AG-UI agent; only the HTTP boundary is
 * synthetic. The thread's last run, as a join replays it, ended when the server running it went away.
 */

const NativeResponse = globalThis.Response;
const channel: AgentChannel = {
  id: "busy-channel",
  name: "Meeting follow-ups",
  agentIds: ["messenger-bot"],
  threadId: "busy-thread",
  active: true,
  lastMessageAt: "2026-12-02T05:13:00.000Z",
};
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
const sent = {
  id: "sent",
  role: "tool",
  toolCallId: "call-dm",
  content: "Sent.",
} satisfies Message;

const CARRY_ON = "Please carry on where you stopped.";
const CARRIED_ON = "I sent Ana the decisions, and I'm on to the next meeting.";

/** The request for the DM, as the server holds it, at whatever it has reached. */
let status: "pending" | "approved" | "completed";
let decidedAt: string | null;
/** The thread's history as the platform's read returns it now. */
let stored: Message[];
/** How the thread's last run ended, as a join replays it. */
let lastRunEnded: "dropped" | "finished";
/** Every run this page asked the runtime for. */
let runs: RunAgentInput[] = [];
/**
 * Set, the next run is cut off part way ("Runner connection dropped") and its stream stays open
 * until this settles, as a stream can for a moment after its RUN_ERROR.
 */
let cutOffHeldOpen: Promise<void> | null = null;
let originalFetch: typeof fetch;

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
        action: {
          botId: "messenger-bot",
          toolRef: "composio-slack/SLACK_SEND_DIRECT_MESSAGE",
          effect: "write",
          scope: "composio-slack",
          threadId: channel.threadId,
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
      if (url.pathname === botGrantsPath("messenger-bot"))
        return botGrantsResponse();
      if (url.pathname === botPath("messenger-bot"))
        return NativeResponse.json({
          bot: { id: "messenger-bot", visibility: "public", canManage: true },
        });
      if (url.pathname === botComponentsPath("messenger-bot"))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: {
            "messenger-bot": { description: "Fixture", capabilities: {} },
          },
          mode: "sse",
          telemetryDisabled: true,
        });
      // A join replays the thread's last run: the one the server running it left part way.
      if (url.pathname.endsWith("/connect"))
        return sse([
          {
            type: "RUN_STARTED",
            threadId: channel.threadId,
            runId: "cut-run",
          },
          { type: "MESSAGES_SNAPSHOT", messages: stored },
          lastRunEnded === "dropped"
            ? { type: "RUN_ERROR", message: "Runner connection dropped" }
            : {
                type: "RUN_FINISHED",
                threadId: channel.threadId,
                runId: "cut-run",
              },
        ]);
      if (url.pathname.endsWith("/run")) {
        const body = (await request.json()) as RunAgentInput;
        runs.push(body);
        if (cutOffHeldOpen) {
          const held = cutOffHeldOpen;
          cutOffHeldOpen = null;
          const said = [
            { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
            {
              type: "TEXT_MESSAGE_START",
              messageId: `reply-${body.runId}`,
              role: "assistant",
            },
            {
              type: "TEXT_MESSAGE_CONTENT",
              messageId: `reply-${body.runId}`,
              delta: "Reading the second transcript now.",
            },
            { type: "TEXT_MESSAGE_END", messageId: `reply-${body.runId}` },
            { type: "RUN_ERROR", message: "Runner connection dropped" },
          ];
          return new NativeResponse(
            new ReadableStream({
              async start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    said
                      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
                      .join(""),
                  ),
                );
                await held;
                controller.close();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        }
        return sse([
          {
            type: "RUN_STARTED",
            threadId: body.threadId,
            runId: body.runId,
          },
          {
            type: "TEXT_MESSAGE_START",
            messageId: `reply-${body.runId}`,
            role: "assistant",
          },
          {
            type: "TEXT_MESSAGE_CONTENT",
            messageId: `reply-${body.runId}`,
            delta: CARRIED_ON,
          },
          { type: "TEXT_MESSAGE_END", messageId: `reply-${body.runId}` },
          { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
        ]);
      }
      // No run going on the thread, as a join token says.
      if (
        url.pathname ===
        `/api/v2/organizations/default/conversations/${channel.id}/join-tokens`
      )
        return NativeResponse.json(
          {
            joinToken: "jt",
            expiresAt: "2026-12-02T05:20:00.000Z",
            threadId: channel.threadId,
            runId: null,
            realtime: { clientUrl: "ws://localhost/client", topic: "thread" },
          },
          { status: 201 },
        );
      // How a run ended: the cut run has no ending kept.
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/runs\/[^/]+$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({
          run: { id: "cut-run", outcome: null, endedAt: null },
        });
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/refused-turns$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({ refusedTurns: [], nextCursor: null });
      if (
        /^\/api\/v2\/organizations\/default\/people\/me\/approval-modes\/[^/]+$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({ asksEveryStep: false });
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
        return NativeResponse.json({ messages: stored });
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

/** `idle`: the DM was sent and the thread's last run finished, so nothing waits and nothing stopped. */
function mounting(idle = false) {
  status = idle ? "completed" : "pending";
  decidedAt = idle ? "2026-12-02T05:16:00.000Z" : null;
  stored = idle ? [ask, send, sent] : [ask, send];
  lastRunEnded = idle ? "finished" : "dropped";
  runs = [];
  cutOffHeldOpen = null;
  queryClient.setQueryData(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: "Waiting for your approval.",
            lastMessageAgentId: "messenger-bot",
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
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat channel={channel} runtimeAgentId="messenger-bot" />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

const WORKING = '.tool-line-running, [data-slot="live-connector-step"]';

test("Carry on pressed while the server still has the turn waits as a queued message, and is sent once when the turn ends", async () => {
  const view = mounting();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  // The turn was interrupted while it waited on the DM: said so, with Carry on.
  const stopped = await view.findByTestId(
    "transcript-stopped",
    {},
    { timeout: 10_000 },
  );
  expect(stopped.textContent).toContain(TURN_INTERRUPTED);

  // The person allows the DM, and the server carries the conversation on: the Bot has the turn.
  await user.click(await view.findByRole("button", { name: "Allow once" }));
  await waitFor(() =>
    expect(view.container.querySelector(WORKING)).not.toBeNull(),
  );

  // Carry on, pressed now, is not lost: it waits, drawn as a message waiting to be sent.
  await user.click(
    within(await view.findByTestId("transcript-stopped")).getByRole("button", {
      name: "Carry on",
    }),
  );
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: `Remove queued message: ${CARRY_ON}` }),
    ).toBeTruthy(),
  );
  // Offered once: its words are already waiting.
  expect(view.queryByRole("button", { name: "Carry on" })).toBeNull();
  // Nothing is asked of the Bot while the server has the turn.
  await act(() => Bun.sleep(700));
  expect(runs).toHaveLength(0);

  // The server finishes carrying the conversation on.
  stored = [ask, send, sent];
  lastRunEnded = "finished";
  status = "completed";
  await act(() => queryClient.invalidateQueries({ queryKey: ["approvals"] }));

  // The waiting Carry on goes, once.
  expect(
    await view.findByText(CARRIED_ON, {}, { timeout: 10_000 }),
  ).toBeTruthy();
  expect(runs).toHaveLength(1);
  expect(runs[0]?.messages.at(-1)).toMatchObject({
    role: "user",
    content: CARRY_ON,
  });
  await waitFor(() =>
    expect(
      view.queryByRole("button", {
        name: `Remove queued message: ${CARRY_ON}`,
      }),
    ).toBeNull(),
  );
  await act(() => Bun.sleep(1_000));
  expect(runs).toHaveLength(1);
}, 30_000);

/*
 * FOUND IN CI, on this change before it was merged: Carry on was hidden for as long as any send from
 * this screen was going, so a turn the person typed that was cut off said it stopped with no Carry
 * on until its stream had closed. On a busy machine WebKit read the notice in that gap. Carry on is
 * held back only while the send a press of it started is going.
 */
test("a typed turn cut off part way says so with its Carry on at once, while its stream is still closing", async () => {
  const view = mounting(true);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await view.findByText(ask.content, {}, { timeout: 10_000 });
  await waitFor(() =>
    expect(view.queryByTestId("transcript-stopped")).toBeNull(),
  );

  const closing = Promise.withResolvers<void>();
  cutOffHeldOpen = closing.promise;
  try {
    await user.type(
      await view.findByRole("textbox", { name: "Message" }),
      "Now the second transcript, please.",
    );
    await user.click(view.getByRole("button", { name: "Send message" }));

    const stopped = await view.findByTestId(
      "transcript-stopped",
      {},
      { timeout: 10_000 },
    );
    expect(stopped.textContent).toContain(TURN_INTERRUPTED);
    // Its run's stream is still open here, so this screen's send has not settled.
    expect(runs).toHaveLength(1);
    expect(
      within(stopped).queryByRole("button", { name: "Carry on" }),
    ).not.toBeNull();
  } finally {
    closing.resolve();
  }
  await act(() => settleReactWork());
}, 30_000);
