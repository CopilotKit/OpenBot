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
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Work OpenBot stopped at a limit carries on from its note's Continue, in one press.
 *
 * FOUND IN DOGFOODING (2026-12-14): a long audit stopped at the cost limit, and the only way on was
 * to type a reply, as the note said. The leaders offer the way on as a button at a limit: Claude's
 * "Claude reached its tool-use limit for this turn." with Continue, Cursor's 25-call stop with its
 * resume, ChatGPT's Continue generating. Continue sends the reply the note names, as the person, so
 * any Bot carries the work on from what it did; it is offered on the conversation's last word only.
 *
 * The real provider, ChannelChat and the real AG-UI agent; only the HTTP boundary is synthetic.
 */

const NativeResponse = globalThis.Response;
const channel: AgentChannel = {
  id: "audit-channel",
  name: "Repo audit",
  agentIds: ["audit-bot"],
  threadId: "audit-thread",
  active: true,
  lastMessageAt: "2026-12-14T23:15:00.000Z",
};
const ask = {
  id: "ask",
  role: "user",
  content: "Audit last month's pull requests.",
} satisfies Message;
const answer = {
  id: "answer",
  role: "assistant",
  content: "I audited 40 of the 90 pull requests. The other 50 are not done.",
} satisfies Message;
const note = {
  id: "openbot-run-guard:budget:audit-run",
  role: "assistant",
  content:
    "The Bot reached its limit for one run. What it got done is above. To finish the rest, reply here and it carries on where it stopped.",
} satisfies Message;

const CARRY_ON = "Please carry on where you stopped.";
const CARRIED_ON = "Carrying on from pull request 41.";

let stored: Message[];
let runs: RunAgentInput[] = [];
let originalFetch: typeof fetch;

const inbox = {
  enabled: true,
  requests: [],
  rules: [],
  teamRules: [],
  questions: [],
} as unknown as ApprovalQueueData & Partial<ApprovalSettingsData>;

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
        const approvals = approvalInboxResponse(url.pathname, inbox);
        if (approvals) return approvals;
      }
      const bots = answerBotsList(url, init, { visible: [] });
      if (bots) return bots;
      if (url.pathname === botGrantsPath("audit-bot"))
        return botGrantsResponse();
      if (url.pathname === botPath("audit-bot"))
        return NativeResponse.json({
          bot: { id: "audit-bot", visibility: "public", canManage: true },
        });
      if (url.pathname === botComponentsPath("audit-bot"))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { "audit-bot": { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      // A join replays the thread's last run: the one OpenBot stopped at its limit, finished.
      if (url.pathname.endsWith("/connect"))
        return sse([
          {
            type: "RUN_STARTED",
            threadId: channel.threadId,
            runId: "audit-run",
          },
          { type: "MESSAGES_SNAPSHOT", messages: stored },
          {
            type: "RUN_FINISHED",
            threadId: channel.threadId,
            runId: "audit-run",
          },
        ]);
      if (url.pathname.endsWith("/run")) {
        const body = (await request.json()) as RunAgentInput;
        runs.push(body);
        return sse([
          { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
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
        url.pathname ===
        `/api/v2/organizations/default/conversations/${channel.id}/join-tokens`
      )
        return NativeResponse.json(
          {
            joinToken: "jt",
            expiresAt: "2026-12-14T23:20:00.000Z",
            threadId: channel.threadId,
            runId: null,
            realtime: { clientUrl: "ws://localhost/client", topic: "thread" },
          },
          { status: 201 },
        );
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/runs\/[^/]+$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({
          run: { id: "audit-run", outcome: null, endedAt: null },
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

function mounting(history: Message[]) {
  stored = history;
  runs = [];
  queryClient.setQueryData(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: note.content,
            lastMessageAgentId: "audit-bot",
            createdAt: "2026-12-14T22:50:00.000Z",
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
        <ChannelChat channel={channel} runtimeAgentId="audit-bot" />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

test("Continue on OpenBot's note at a limit sends the reply that carries the work on, once", async () => {
  const view = mounting([ask, answer, note]);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const said = await view.findByRole(
    "note",
    { name: "Note from OpenBot" },
    { timeout: 10_000 },
  );
  await user.click(within(said).getByRole("button", { name: "Continue" }));

  expect(
    await view.findByText(CARRIED_ON, {}, { timeout: 10_000 }),
  ).toBeTruthy();
  expect(runs).toHaveLength(1);
  expect(runs[0]?.messages.at(-1)).toMatchObject({
    role: "user",
    content: CARRY_ON,
  });
  // Carried on, the note is no longer the last word: it offers Continue no more.
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Continue" })).toBeNull(),
  );
  await act(() => Bun.sleep(500));
  expect(runs).toHaveLength(1);
}, 30_000);

test("an older stop, already carried on, offers no Continue", async () => {
  const view = mounting([
    ask,
    answer,
    note,
    { id: "reply", role: "user", content: CARRY_ON },
    { id: "done", role: "assistant", content: "All 90 are audited." },
  ]);
  await view.findByRole(
    "note",
    { name: "Note from OpenBot" },
    { timeout: 10_000 },
  );
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
}, 30_000);
