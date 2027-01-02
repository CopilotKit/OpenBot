import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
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

// Somebody signed in: what the page keeps of theirs (the queue) is kept as theirs (tests/signed-in.ts).
signedInForEachTest();

/**
 * A MESSAGE SENT WHILE THE BOT IS STILL ANSWERING, WHEN THIS PAGE DOESN'T KNOW IT YET, WAITS FOR THE
 * ANSWER AND THEN GOES, ONCE.
 *
 * A page just loaded, opened from a link, or opened while a run started on another device: the join
 * has heard nothing of the run yet and the roster doesn't list it, so nothing here says the Bot is
 * answering. A message sent then ends the join's replay at once (send-leaves-at-once.test.tsx), and
 * the join, carrying no turn, is let go. The server still has the run, so it refuses the message's
 * run as busy. The message then waits as queued, shown once, with Remove; goes by itself once the
 * server says the Bot is free; and the reply that was going is on screen whole, before it, and in
 * the run the message goes in.
 *
 * Found by this test: the message went once the server was free, but nothing followed the turn it
 * had waited for. The reply never reached the screen, and the Bot was sent the message without its
 * own reply before it (`followRefusingRun` in channel-chat.tsx).
 *
 * Everything here is real but the server: the conversation screen, its box and queue, the join, the
 * reads, the server's run status and the runs. The server's run ends a moment after the refusal,
 * as a reply being written does, and the thread it keeps then holds the reply.
 */

const NativeResponse = globalThis.Response;
const BOT = "unseen-bot";
const EARLIER = "Draft the reply to Dana.";
const REPLY = "Here is the draft for Dana, start to finish.";
const QUESTION = "Make it shorter, please.";
const ANSWER = "Shorter now.";
/** `JOIN_DEADLINE_MS` in channel-chat.tsx, and the bound on a send's wait for the join. */
const JOIN_DEADLINE_MS = 1500;
const SEND_WAITS_FOR_JOIN_MS = 20_000;
/** How long the server's run goes on after it refused the message's run. */
const REPLY_ENDS_AFTER_MS = 600;

// The join's replay never ends on its own, as a long conversation's doesn't: only a send ends it.
const never = new Promise<void>(() => {});
await mockModuleForThisFile("@/lib/copilot/join-thread", (before) => {
  const real = before.afterMs as (ms: number) => Promise<void>;
  return {
    ...before,
    afterMs: (ms: number) =>
      ms === SEND_WAITS_FOR_JOIN_MS || ms === JOIN_DEADLINE_MS
        ? never
        : real(ms),
  };
});

const channel: AgentChannel = {
  id: "unseen-channel",
  name: "Mail Bot",
  agentIds: [BOT],
  threadId: "unseen-thread",
  active: true,
  lastMessageAt: "2026-12-30T10:06:00.000Z",
};

const SERVER_RUN = "server-run";
const earlier = { id: "earlier-question", role: "user", content: EARLIER };
const reply = { id: "server-reply", role: "assistant", content: REPLY };

/** What the server holds: its run going (and its thread without the reply) until the run ends. */
let serverRunGoing = true;
let stored: Record<string, unknown>[] = [earlier];
/** Every run asked for, with whether it was refused. */
const runs: { input: RunAgentInput; refused: boolean }[] = [];
let joins = 0;
let originalFetch: typeof fetch;

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** A join that has heard nothing of the run going: it ends only when the page ends it. */
function silentReplay(
  signal: AbortSignal | null | undefined,
): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () =>
      reject(new DOMException("Aborted", "AbortError")),
    );
  });
}

function endServerRun() {
  if (!serverRunGoing) return;
  serverRunGoing = false;
  stored = [earlier, reply];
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
        joins += 1;
        // The page's first join hears nothing; a later one, while the run goes, streams its reply.
        if (joins === 1) return silentReplay(signal);
        if (!serverRunGoing) return sse([]);
        endServerRun();
        return sse([
          {
            type: "RUN_STARTED",
            threadId: channel.threadId,
            runId: SERVER_RUN,
          },
          {
            type: "TEXT_MESSAGE_START",
            messageId: reply.id,
            role: "assistant",
          },
          { type: "TEXT_MESSAGE_CONTENT", messageId: reply.id, delta: REPLY },
          { type: "TEXT_MESSAGE_END", messageId: reply.id },
          {
            type: "RUN_FINISHED",
            threadId: channel.threadId,
            runId: SERVER_RUN,
          },
        ]);
      }
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: stored });
      if (url.pathname.endsWith(`/conversations/${channel.id}/run-status`))
        return NativeResponse.json(
          serverRunGoing
            ? { runId: SERVER_RUN, lastRun: null }
            : {
                runId: null,
                lastRun: {
                  id: SERVER_RUN,
                  outcome: "succeeded",
                  endedAt: new Date().toISOString(),
                },
              },
        );
      const ran = url.pathname.match(
        new RegExp(`/conversations/${channel.id}/runs/([^/]+)$`),
      );
      if (ran)
        return NativeResponse.json({
          run: {
            id: decodeURIComponent(ran[1] ?? ""),
            outcome: "succeeded",
            endedAt: new Date().toISOString(),
          },
        });
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/voice-sessions$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (url.pathname.endsWith("/run")) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        const body = JSON.parse(await request.text()) as RunAgentInput;
        const { threadId, runId } = body;
        if (serverRunGoing) {
          runs.push({ input: body, refused: true });
          // The run ends a moment later, as the reply being written does.
          setTimeout(endServerRun, REPLY_ENDS_AFTER_MS);
          // As the runtime refuses a run while the thread's last one is still going.
          return sse([
            {
              type: "RUN_ERROR",
              message: "Thread already running",
              code: "THREAD_ALREADY_RUNNING",
            },
          ]);
        }
        runs.push({ input: body, refused: false });
        const sent = body.messages.filter((message) => message.role === "user");
        const answer = {
          id: `answer-${runs.length}`,
          role: "assistant",
          content: ANSWER,
        };
        stored = [...stored, ...sent.slice(-1), answer];
        return sse([
          { type: "RUN_STARTED", threadId, runId },
          {
            type: "TEXT_MESSAGE_START",
            messageId: answer.id,
            role: "assistant",
          },
          { type: "TEXT_MESSAGE_CONTENT", messageId: answer.id, delta: ANSWER },
          { type: "TEXT_MESSAGE_END", messageId: answer.id },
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
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function textOf(message: Message): string {
  return typeof message.content === "string"
    ? message.content
    : JSON.stringify(message.content);
}

test("a message sent into a reply this page hasn't heard of waits as queued, then goes once, after the whole reply", async () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat channel={channel} runtimeAgentId={BOT} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  const editor = await view.findByRole("textbox", { name: "Message" });
  await waitFor(() =>
    expect(editor.getAttribute("aria-disabled")).not.toBe("true"),
  );
  await user.click(editor);
  await user.keyboard(QUESTION);
  await user.keyboard("{Enter}");

  // Refused as busy: the message waits as queued, with Remove, shown once.
  await waitFor(() => expect(runs.some((run) => run.refused)).toBe(true), {
    timeout: 8000,
  });
  await waitFor(() =>
    expect(
      view.container.querySelector("[aria-label^='Remove queued message']"),
    ).not.toBeNull(),
  );
  expect(view.getAllByText(QUESTION, { exact: true })).toHaveLength(1);

  // It goes by itself once the Bot is free, once.
  await waitFor(() => expect(runs.some((run) => !run.refused)).toBe(true), {
    timeout: 10_000,
  });
  await waitFor(() => expect(view.queryByText(ANSWER)).not.toBeNull(), {
    timeout: 5000,
  });
  const accepted = runs.filter((run) => !run.refused);
  expect(accepted).toHaveLength(1);
  const asked = accepted[0]?.input.messages.filter(
    (message) => message.role === "user" && textOf(message) === QUESTION,
  );
  expect(asked).toHaveLength(1);
  // The Bot reads its own reply before the message: the conversation as it is, in order.
  expect(accepted[0]?.input.messages.map((message) => message.id)).toEqual([
    earlier.id,
    reply.id,
    asked?.[0]?.id ?? "",
  ]);
  expect(
    view.container.querySelector("[aria-label^='Remove queued message']"),
  ).toBeNull();

  // The reply that was going is on screen whole, before the message, which is on screen once.
  await waitFor(() =>
    expect(view.getAllByText(REPLY, { exact: true })).toHaveLength(1),
  );
  expect(view.getAllByText(QUESTION, { exact: true })).toHaveLength(1);
  const page = view.container.textContent ?? "";
  expect(page.indexOf(EARLIER)).toBeLessThan(page.indexOf(REPLY));
  expect(page.indexOf(REPLY)).toBeLessThan(page.indexOf(QUESTION));
  expect(page.indexOf(QUESTION)).toBeLessThan(page.indexOf(ANSWER));
}, 30_000);
