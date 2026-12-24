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
 * A turn the server gave up carrying on after the person's decision reads as stopped, with Continue.
 *
 * FOUND IN THE NIGHTLY SOAK (long turns, 2 December), with Intelligence under load: the person allowed
 * a DM, the DM went out, and the server could not carry the conversation on after it (its lock held,
 * the platform failing) for longer than it waits, so it ended the request as `left`. The step said
 * what came of the DM, but the turn itself just stopped: "Send direct message" turning under
 * "Allowed once", and no way on but to think of something to type.
 *
 * The real provider, ChannelChat and the real AG-UI agent; only the HTTP boundary is synthetic. The
 * history ends on the step the run stopped on to ask, as the thread holds it when the carry-on never
 * ran. The inbox is the server's own record of the request.
 */

const NativeResponse = globalThis.Response;
const channel: AgentChannel = {
  id: "dm-channel",
  name: "Meeting follow-ups",
  agentIds: ["messenger-bot"],
  threadId: "dm-thread",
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

const LEFT_DONE =
  "Done: send direct message on Slack. OpenBot couldn't carry on the conversation after that, so nothing else was done. Send a message to continue.";
const LEFT_DECLINED =
  "Done: send direct message on Slack. The model declined to answer this message. OpenBot tried again, and it declined again. Its safety checks flagged it under the provider's usage policy, which can happen to ordinary work. Edit or remove your last message and try again, or start a new conversation.";
const LEFT_ANSWER = "Sent.";
const CARRIED_ON = "I sent Ana the decisions, and I'm on to the next meeting.";

/** The request for the DM, as the server holds it, at whatever it has reached. */
let status: "pending" | "approved" | "consumed" | "completed";
let decidedAt: string | null;
/** What came of it when the server could not carry the conversation on after it. */
let left:
  | { done: boolean; message: string; answer: string; kind?: string }
  | undefined;
/** The thread's history as the platform's read returns it now. */
let stored: Message[];
/** Every run this page asked the runtime for. */
let runs: RunAgentInput[] = [];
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
        ...(left ? { decision: "allow_once", left } : {}),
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
      // Nothing running on the thread: the conversation is drawn from its history.
      if (url.pathname.endsWith("/connect"))
        return new NativeResponse(null, { status: 204 });
      if (url.pathname.endsWith("/run")) {
        const body = (await request.json()) as RunAgentInput;
        runs.push(body);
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

function mounting() {
  status = "pending";
  decidedAt = null;
  left = undefined;
  stored = [ask, send];
  runs = [];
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

const WORKING = ".tool-line-running";

/** The person allows the DM, and the server carries the conversation on: shown as working. */
async function allowed(view: ReturnType<typeof mounting>) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await view.findByRole("button", { name: "Allow once" }));
  await waitFor(() =>
    expect(view.container.querySelector(WORKING)).not.toBeNull(),
  );
  return user;
}

test("a decision the server could not carry the conversation on from ends the turn as stopped, with Continue, which carries it on once", async () => {
  const view = mounting();
  const user = await allowed(view);
  expect(view.queryByTestId("transcript-stopped")).toBeNull();

  // The DM went out, and the server gave up carrying the conversation on after it.
  status = "completed";
  left = { done: true, message: LEFT_DONE, answer: LEFT_ANSWER };
  await act(() => queryClient.invalidateQueries({ queryKey: ["approvals"] }));

  /*
   * Not working any more, and the turn says how it ended, once, in the server's words: what came of
   * the DM and why the turn went no further. FOUND ON STAGING (DB51): it was said under the step and
   * again under the turn as "The Bot was interrupted", which was not the reason the server had.
   */
  const stopped = await view.findByRole("group", {
    name: "How the turn ended",
  });
  await waitFor(() => expect(view.container.querySelector(WORKING)).toBeNull());
  expect(within(stopped).getByRole("alert").textContent).toBe(LEFT_DONE);
  expect(stopped.textContent).not.toContain(TURN_INTERRUPTED);
  expect(view.getAllByText(LEFT_DONE)).toHaveLength(1);
  expect(view.queryByTestId("approval-left")).toBeNull();
  expect(
    view.getAllByRole("group", { name: "How the turn ended" }),
  ).toHaveLength(1);

  // Continue: one run, which tells the Bot the DM went out and asks it to go on.
  await user.click(within(stopped).getByRole("button", { name: "Continue" }));
  expect(await view.findByText(CARRIED_ON)).toBeTruthy();
  expect(runs).toHaveLength(1);
  const [run] = runs;
  expect(run?.messages.at(-1)).toMatchObject({
    role: "user",
    content: "Please carry on where you stopped.",
  });
  expect(
    run?.messages.find(
      (message) => message.role === "tool" && message.toolCallId === "call-dm",
    )?.content,
  ).toBe(LEFT_ANSWER);
  // The turn is going again: no notice, and no second Continue.
  await waitFor(() =>
    expect(view.queryByTestId("transcript-stopped")).toBeNull(),
  );
  await act(() => Bun.sleep(200));
  expect(runs).toHaveLength(1);
}, 30_000);

/*
 * THE KIND IS THE SERVER'S, NOT GUESSED FROM A RUN THIS PAGE MAY NEVER HEAR. Found on the real stack
 * in Chromium: the model refused the run that carried the turn on after "Allow once", this page never
 * heard that run's error, and the server's sentence was said as a failure. Here the carried run is
 * never heard at all (the join brings nothing), as there.
 */
test("a decision the model declined to carry on from is said as the model declining, from the server's kind", async () => {
  const view = mounting();
  await allowed(view);
  status = "completed";
  left = {
    done: true,
    message: LEFT_DECLINED,
    answer: LEFT_ANSWER,
    kind: "declined",
  };
  await act(() => queryClient.invalidateQueries({ queryKey: ["approvals"] }));
  const stopped = await view.findByRole("group", {
    name: "How the turn ended",
  });
  await waitFor(() => expect(view.container.querySelector(WORKING)).toBeNull());
  expect(stopped.getAttribute("data-ending")).toBe("declined");
  expect(within(stopped).getAllByRole("alert")).toHaveLength(1);
  expect(
    view.getAllByRole("group", { name: "How the turn ended" }),
  ).toHaveLength(1);
}, 30_000);

/** From a server that doesn't say why (no `kind`), and with no run heard, it is a failure. */
test("a decision left without a kind, from an older server, is said as a failure in the server's words", async () => {
  const view = mounting();
  await allowed(view);
  status = "completed";
  left = { done: true, message: LEFT_DONE, answer: LEFT_ANSWER };
  await act(() => queryClient.invalidateQueries({ queryKey: ["approvals"] }));
  const stopped = await view.findByRole("group", {
    name: "How the turn ended",
  });
  expect(stopped.getAttribute("data-ending")).toBe("failed");
  expect(within(stopped).getByRole("alert").textContent).toBe(LEFT_DONE);
}, 30_000);

test("a decision the server carried the conversation on from shows no stopped notice", async () => {
  const view = mounting();
  await allowed(view);

  // Carried on to its end: the step has its result and the Bot answered.
  stored = [
    ask,
    send,
    {
      id: "sent",
      role: "tool",
      toolCallId: "call-dm",
      content: "Sent.",
    } satisfies Message,
    { id: "reply", role: "assistant", content: CARRIED_ON } satisfies Message,
  ];
  status = "completed";
  await act(() => queryClient.invalidateQueries({ queryKey: ["approvals"] }));

  expect(await view.findByText(CARRIED_ON)).toBeTruthy();
  await waitFor(() => expect(view.container.querySelector(WORKING)).toBeNull());
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  expect(runs).toHaveLength(0);
}, 30_000);
