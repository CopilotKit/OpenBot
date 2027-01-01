import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import type { RunAgentInput } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { localStore, sessionStore } from "@openbot/shared/browser-storage";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ChannelChat } from "@/components/channels/channel-chat";
import {
  forgetSendingHere,
  forgetUnsent,
} from "@/components/channels/composer/kept-first-message";
import { forgetQueuedMessages } from "@/components/channels/composer/queue-store";
import { sendOnOpen } from "@/components/channels/composer/send-on-open";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import { forgetLeaving, pageLeaving } from "@/lib/cancelled-reads";
import type { AgentChannel } from "@/lib/channels/queries";
import { forgetAgents } from "@/lib/copilot/kept-agents";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import { conversationOf, conversationPath } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A MESSAGE NOT YET SENT HAS ONE OWNER ACROSS A RELOAD: THE COPY KEPT FOR THE NEXT PAGE.
 *
 * A message is kept in this browser from the moment it is drawn until the server has it, and a page
 * that is going never lets go of that copy: the next page reads the thread and puts the words back
 * in the box only if the server never got them (kept-first-message.ts). A run refused because the
 * Bot still had the turn is parked in the queue instead, which goes again by itself once the Bot is
 * free, and is kept in the tab across a reload. Refused while the page was going, the message was
 * both: parked in the queue and kept for the next page, which sent it from the queue by itself while
 * its box offered the same words again.
 *
 * Here the run is refused as a run still going refuses it (the thread is locked), as the page
 * begins to leave. Everything else is real: the conversation screen, its box and queue, the
 * message asked to send as it opens (Home's `sendOnOpen`), the join and the run request.
 */

const NativeResponse = globalThis.Response;
const BOT = "keptowner-bot";
const QUESTION = "Draft the quarterly update for the board.";

const channel: AgentChannel = {
  id: "keptowner-channel",
  name: "Writer Bot",
  agentIds: [BOT],
  threadId: "keptowner-thread",
  active: true,
  lastMessageAt: "2026-12-30T10:06:00.000Z",
};

/** Whether the page begins to leave as the run is asked for. */
let leaveAsItSends = false;
/** Runs refused before one is let through: the first, here. */
let refuse = 1;
let runs = 0;
let originalFetch: typeof fetch;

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
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      const bots = answerBotsList(url, init, { visible: [] });
      if (bots) return bots;
      if (url.pathname === botPath(BOT))
        return NativeResponse.json({
          bot: { id: BOT, visibility: "public", canManage: true },
        });
      if (url.pathname === botGrantsPath(BOT))
        return botGrantsResponse({ tools: [], skills: [] });
      if (url.pathname === botComponentsPath(BOT))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      // A conversation with nothing in it yet: the join ends at once.
      if (url.pathname.endsWith("/connect")) return sse([]);
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: [] });
      if (url.pathname.endsWith("/run")) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        const { threadId, runId } = JSON.parse(
          await request.text(),
        ) as RunAgentInput;
        runs += 1;
        if (leaveAsItSends) window.dispatchEvent(new Event("beforeunload"));
        if (refuse > 0) {
          refuse -= 1;
          // As the runtime refuses a run while the thread's last one is still going.
          return sse([
            {
              type: "RUN_ERROR",
              message: "Thread already running",
              code: "THREAD_ALREADY_RUNNING",
            },
          ]);
        }
        return sse([
          { type: "RUN_STARTED", threadId, runId },
          { type: "RUN_FINISHED", threadId, runId },
        ]);
      }
      if (url.pathname === conversationPath(channel.id) && method === "GET")
        return NativeResponse.json({ conversation: conversationOf(channel) });
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/(activity|signal-busy|mark-read)$/.test(
          url.pathname,
        ) &&
        method === "POST"
      )
        return new NativeResponse(null, { status: 204 });
      // Anything else this screen asks for has nothing to say here.
      return new NativeResponse(null, { status: 404 });
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});

// Signed in, so what the page keeps is somebody's (`savedDraftKey`).
beforeEach(() => {
  setCurrentOrganization("default");
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "sam",
    name: "Sam Lee",
    email: "sam@example.com",
  } as AuthenticatedUser);
  // Listening for the page going, as the page is from its first request on.
  expect(pageLeaving()).toBe(false);
});

afterEach(async () => {
  cleanup();
  await settleReactWork();
  forgetLeaving();
  forgetUnsent(channel.id);
  forgetSendingHere();
  forgetQueuedMessages();
  localStore().clear();
  sessionStore().clear();
  queryClient.clear();
  forgetAgents();
  leaveAsItSends = false;
  refuse = 1;
  runs = 0;
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** Every place in the browser's storage that holds the message: what a next page would find. */
function holders(): string[] {
  const found: string[] = [];
  for (const store of [localStore(), sessionStore()])
    for (let index = 0; index < store.length; index++) {
      const key = store.key(index);
      if (key && (store.getItem(key) ?? "").includes(QUESTION))
        found.push(key);
    }
  return found;
}

function open() {
  sendOnOpen(channel.id, QUESTION);
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat channel={channel} runtimeAgentId={BOT} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

test("a message refused as busy while its page is leaving is kept for the next page alone, never parked in the queue too", async () => {
  leaveAsItSends = true;
  const view = open();
  await waitFor(() => expect(runs).toBe(1), { timeout: 8000 });
  // The refusal is settled: the message off the screen (kept), or drawn as queued (parked).
  await waitFor(
    () => {
      const queued = view.container.querySelector(
        "[aria-label^='Remove queued message']",
      );
      expect(
        queued !== null || view.queryAllByText(QUESTION).length === 0,
      ).toBe(true);
    },
    { timeout: 8000 },
  );
  await settleReactWork();
  // One owner: the copy kept for the next page, nothing in the queue.
  expect(
    view.container.querySelector("[aria-label^='Remove queued message']"),
  ).toBeNull();
  const kept = holders();
  expect(kept).toHaveLength(1);
  expect(kept[0]).toContain(encodeURIComponent("unsent:"));
  expect(runs).toBe(1);
}, 20_000);

test("a message refused as busy on a page that stays is parked, the queue its one owner, and goes once the Bot is free", async () => {
  const view = open();
  await waitFor(() => expect(runs).toBe(1), { timeout: 8000 });
  await waitFor(
    () =>
      expect(
        view.container.querySelector("[aria-label^='Remove queued message']"),
      ).not.toBeNull(),
    { timeout: 8000 },
  );
  // Parked: the queue holds it, and the copy kept for a reload is let go.
  const parked = holders();
  expect(parked).toHaveLength(1);
  expect(parked[0]).not.toContain(encodeURIComponent("unsent:"));
  // Tried again by itself once the Bot is free, and sent once.
  await waitFor(() => expect(runs).toBe(2), { timeout: 8000 });
  await waitFor(() =>
    expect(
      view.container.querySelector("[aria-label^='Remove queued message']"),
    ).toBeNull(),
  );
  await waitFor(() => expect(holders()).toHaveLength(0));
}, 20_000);
