import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { Profiler } from "react";
import { ChannelChat } from "@/components/channels/channel-chat";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A LONG THREAD'S REPLAY DRAWS THE CONVERSATION ABOUT AS OFTEN AS IT DID, NOT ONCE MORE PER RUN.
 *
 * Found by long-turn-reopen.test.tsx in WebKit (OpenBot #3827): the conversation read how its last
 * run ended from a record it subscribed to, which changed at every run's start and end. Opening a
 * thread whose replay holds hundreds of runs (a long turn of steps, each a run of its own) drew the
 * whole conversation again at each of them, and the renderer's memory opening one went from 1.7 to
 * 2.2 GiB. The record is read as the screen draws now, and a run's end draws it anyway.
 *
 * Counted with React's Profiler: how many times the conversation is drawn while a thread of
 * {@link RUNS} runs replays, against how many runs there are. Each run's start and end drawing it
 * again is at least two draws a run.
 */

const RUNS = 300;
const NativeResponse = globalThis.Response;
const channel: AgentChannel = {
  id: "replay-channel",
  name: "Long turn",
  agentIds: ["replay-bot"],
  threadId: "replay-thread",
  active: true,
  lastMessageAt: "2026-12-12T09:00:00.000Z",
};
const LAST = `Step ${RUNS} done.`;
let originalFetch: typeof fetch;

/** The thread: a person's ask, then a run per step, each saying one line. */
function thread(): { events: unknown[]; stored: Message[] } {
  const events: unknown[] = [];
  const stored: Message[] = [
    { id: "ask", role: "user", content: "Work through every step." },
  ];
  for (let step = 1; step <= RUNS; step++) {
    const runId = `run-${step}`;
    const messageId = `said-${step}`;
    const text = `Step ${step} done.`;
    events.push(
      { type: "RUN_STARTED", threadId: channel.threadId, runId },
      { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId, delta: text },
      { type: "TEXT_MESSAGE_END", messageId },
      { type: "RUN_FINISHED", threadId: channel.threadId, runId },
    );
    stored.push({ id: messageId, role: "assistant", content: text });
  }
  return { events, stored };
}
const { events, stored } = thread();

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
      const bots = answerBotsList(url, init, { visible: [] });
      if (bots) return bots;
      if (url.pathname === botGrantsPath("replay-bot"))
        return botGrantsResponse();
      if (url.pathname === botPath("replay-bot"))
        return NativeResponse.json({
          bot: { id: "replay-bot", visibility: "public", canManage: true },
        });
      if (url.pathname === botComponentsPath("replay-bot"))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: {
            "replay-bot": { description: "Fixture", capabilities: {} },
          },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect"))
        return new NativeResponse(
          events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: stored });
      if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (/\/conversations\/[^/]+\/voice-sessions$/.test(url.pathname))
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/conversations\/[^/]+\/refused-turns$/.test(url.pathname))
        return NativeResponse.json({ refusedTurns: [], nextCursor: null });
      return NativeResponse.json(
        { type: "about:blank", title: "Not found", status: 404 },
        {
          status: 404,
          headers: { "content-type": "application/problem+json" },
        },
      );
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

test("a long thread's replay does not draw the conversation again at each run's start and end", async () => {
  queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: "2026-12-12T09:00:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  let draws = 0;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <Profiler
          id="conversation"
          onRender={() => {
            draws += 1;
          }}
        >
          <ChannelChat channel={channel} runtimeAgentId="replay-bot" />
        </Profiler>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  await view.findByText(LAST, {}, { timeout: 20_000 });
  // Given what is still on its way time to land.
  await new Promise((resolve) => setTimeout(resolve, 500));
  await waitFor(() => expect(view.queryByText(LAST)).not.toBeNull());
  console.log(`[replay-draws] ${draws} draws for ${RUNS} runs`);
  // At least two draws a run when each run's start and end draws it again.
  expect(draws).toBeLessThan(RUNS);
}, 60_000);
