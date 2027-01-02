import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ChannelChat } from "@/components/channels/channel-chat";
import { sendOnOpen } from "@/components/channels/composer/send-on-open";
import type { AgentChannel } from "@/lib/channels/queries";
import { forgetAgents } from "@/lib/copilot/kept-agents";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import { conversationOf, conversationPath } from "./conversations-api";
import { mockModuleForThisFile } from "./module-mock";
import { settleReactWork } from "./settle-react-work";
import { signedInForEachTest } from "./signed-in";

// Somebody signed in: what the page keeps of theirs is kept as theirs (tests/signed-in.ts).
signedInForEachTest();

/**
 * A MESSAGE SENT INTO A CONVERSATION WITH A HISTORY LEAVES AT ONCE, NOT AFTER THE JOIN.
 *
 * Home's Send into a Bot's main chat, measured in real browsers (1 Jan 2027): the run left 1.8 s after
 * Send in Chromium and 2 s in WebKit. The message waited, one after another, for the conversation's
 * join to replay a long thread until its 1.5 s deadline, then for the store to be read, then (with
 * a call left unanswered in the dock) for the store to be read again. Claude and ChatGPT send the
 * moment Send is pressed and let the page catch up beside it.
 *
 * Here the join's replay never ends on its own, as a long main chat's doesn't, and its deadline is a
 * stand-in that never comes: a send that waits for the join's end never leaves. The store answers at
 * once, and so do the voice chats. Everything else is real: the conversation screen, its box, the
 * message asked to send as it opens (Home's `sendOnOpen`), the join, the reads and the run request.
 *
 * And the run carries exactly what it carried when the join ended at its deadline: the same
 * messages, in the same order, the voice chats and the repair of a call nothing answered.
 */

const NativeResponse = globalThis.Response;
const BOT = "sendjoin-bot";
const QUESTION = "Can you move my 3pm to Thursday?";
const VOICE_SUMMARY = "Agreed on a Thursday slot for the review.";
/** `JOIN_DEADLINE_MS` in channel-chat.tsx, and the bound on a send's wait for the join. */
const JOIN_DEADLINE_MS = 1500;
const SEND_WAITS_FOR_JOIN_MS = 20_000;

/** When the join's deadline comes: never (a replay longer than any wait) or at once. */
let deadline: "never" | "at once" = "never";
const never = new Promise<void>(() => {});
await mockModuleForThisFile("@/lib/copilot/join-thread", (before) => {
  const real = before.afterMs as (ms: number) => Promise<void>;
  return {
    ...before,
    afterMs: (ms: number) => {
      if (ms === SEND_WAITS_FOR_JOIN_MS) return never;
      if (ms === JOIN_DEADLINE_MS)
        return deadline === "never" ? never : Promise.resolve();
      return real(ms);
    },
  };
});

const channel: AgentChannel = {
  id: "sendjoin-channel",
  name: "Calendar Bot",
  agentIds: [BOT],
  threadId: "sendjoin-thread",
  active: true,
  lastMessageAt: "2026-12-30T10:06:00.000Z",
};

/** The thread as the store holds it: a turn whose lookup nothing answered (a call in the dock). */
const stored = [
  {
    id: "earlier-question",
    role: "user",
    content: "What's on my calendar today?",
  },
  {
    id: "earlier-lookup",
    role: "assistant",
    content: "Let me look.",
    toolCalls: [
      {
        id: "call-calendar",
        type: "function",
        function: { name: "calendar_lookup", arguments: '{"day":"today"}' },
      },
    ],
  },
];

const voiceCall = {
  id: "voice-call-1",
  conversationId: channel.id,
  anchorMessageId: "earlier-lookup",
  startedAt: "2026-12-30T10:00:00.000Z",
  endedAt: "2026-12-30T10:05:00.000Z",
  transcript: [],
  durationSeconds: 300,
  summary: VOICE_SUMMARY,
  summaryStatus: "ready",
};

/** The run requests that left, as sent, and how many store reads had been asked for by then. */
let runs: { body: string; readsBefore: number }[] = [];
let storeReads = 0;
let originalFetch: typeof fetch;

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** A join whose replay is still coming when anyone asks: it ends only when the page ends it. */
function replayStillComing(
  signal: AbortSignal | null | undefined,
): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () =>
      reject(new DOMException("Aborted", "AbortError")),
    );
  });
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
      const signal =
        init?.signal ?? (input instanceof Request ? input.signal : null);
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
      if (url.pathname.endsWith("/connect")) {
        return replayStillComing(signal);
      }
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname)) {
        storeReads += 1;
        return NativeResponse.json({ messages: stored });
      }
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/voice-sessions$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({ sessions: [voiceCall], nextCursor: null });
      if (url.pathname.endsWith("/run")) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        const body = await request.text();
        runs.push({ body, readsBefore: storeReads });
        const { threadId, runId } = JSON.parse(body) as RunAgentInput;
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

afterEach(() => {
  cleanup();
  queryClient.clear();
  forgetAgents();
  runs = [];
  storeReads = 0;
  deadline = "never";
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** Home's Send into this conversation: the message goes as its screen opens. */
async function sendAsItOpens(): Promise<{ body: string; readsBefore: number }> {
  sendOnOpen(channel.id, QUESTION);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat channel={channel} runtimeAgentId={BOT} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(runs.length).toBeGreaterThan(0), {
    timeout: 8000,
  });
  // On screen once.
  await waitFor(() =>
    expect(view.getAllByText(QUESTION, { exact: true })).toHaveLength(1),
  );
  /*
   * The history came from the store, read once with the join: a join the send ends before its
   * request has gone (Home's Send, as the conversation opens) asks nothing of the server, as one
   * ended at its deadline asks nothing more.
   */
  expect(storeReads).toBeGreaterThan(0);
  const [run] = runs;
  if (!run) throw new Error("No run left");
  return run;
}

/**
 * The run's body with what is made new for every run named alike: its id, its request's id, the
 * person's message's id and the id of each answer the repair writes for a call nothing answered.
 * Everything the model reads (the words, the order, the calls, the voice chats) is compared as sent.
 */
function comparable(body: string): string {
  const input = JSON.parse(body) as RunAgentInput;
  const made = new Map<string, string>([[input.runId, "<run>"]]);
  for (const message of input.messages) {
    if (message.role === "user" && textOf(message) === QUESTION)
      made.set(message.id, "<message>");
    if (message.role === "tool")
      made.set(message.id, `<repair ${message.toolCallId}>`);
  }
  const props = input.forwardedProps as Record<string, unknown> | undefined;
  const requestId = props?.__copilotkitRequestId;
  if (typeof requestId === "string") made.set(requestId, "<request>");
  let text = body;
  for (const [id, name] of made) text = text.split(id).join(name);
  return text;
}

function textOf(message: Message): string {
  return typeof message.content === "string"
    ? message.content
    : JSON.stringify(message.content);
}

let bodyWhenSendEndsTheJoin: string | null = null;

test("a message sent as a conversation opens leaves without waiting for the join's replay, after one read of the store", async () => {
  deadline = "never";
  const run = await sendAsItOpens();
  const input = JSON.parse(run.body) as RunAgentInput;
  // The whole conversation, in order, then the person's message once, last.
  const ids = input.messages.map((message) => message.id);
  expect(ids.slice(0, 2)).toEqual(["earlier-question", "earlier-lookup"]);
  const asked = input.messages.filter(
    (message) => message.role === "user" && textOf(message) === QUESTION,
  );
  expect(asked).toHaveLength(1);
  expect(input.messages.at(-1)?.id).toBe(asked[0]?.id);
  // The call nothing answered is answered as the repair says, before the person's words.
  expect(
    input.messages.some(
      (message) =>
        message.role === "tool" && message.toolCallId === "call-calendar",
    ),
  ).toBe(true);
  // The voice chats are in it.
  expect(JSON.stringify(input.context)).toContain(VOICE_SUMMARY);
  // The store was read with the join (and for it), never once more in front of the run.
  expect(run.readsBefore).toBeLessThanOrEqual(2);
  bodyWhenSendEndsTheJoin = comparable(run.body);
}, 20_000);

test("the run carries exactly what it carried when the join ended at its deadline", async () => {
  deadline = "at once";
  const run = await sendAsItOpens();
  expect(bodyWhenSendEndsTheJoin).not.toBeNull();
  expect(comparable(run.body)).toBe(bodyWhenSendEndsTheJoin ?? "");
}, 20_000);
