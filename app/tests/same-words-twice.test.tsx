import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { localStore, sessionStore } from "@openbot/shared/browser-storage";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import {
  forgetSendingHere,
  forgetUnsent,
} from "@/components/channels/composer/kept-first-message";
import { forgetQueuedMessages } from "@/components/channels/composer/queue-store";
import { stashFirstMessage } from "@/components/channels/transcript-messages";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import { forgetLeaving } from "@/lib/cancelled-reads";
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

setDefaultTimeout(30_000);

/**
 * TWO PRESSES OF SEND ARE TWO MESSAGES, WHATEVER THEIR WORDS.
 *
 * Seen in real use: a person sent the same words twice at once and the second vanished. It left the
 * box and never showed, with nothing said; the Bot had read both and answered once. ChatGPT, Claude
 * and Gemini each show every message a person sends, the same words twice included, and Claude Code
 * shows a message typed while it works in the transcript where it was taken in.
 *
 * The second press lands while the first is still leaving, so it is handed to the Bot for its next
 * step (lib/channels/mid-turn.ts). The server says a step read it, and the run this tab heard never
 * carried it. It is drawn where it was read, so what is said after it stays after it, and never at
 * the bottom of the conversation opened again. Everything else is real: the conversation screen, its
 * box and queue, the first message handed on by the screen that made the conversation
 * (`stashFirstMessage`), the hand-off, the take-back, the run requests and the history reads.
 */

const NativeResponse = globalThis.Response;
const BOT = "samewords-bot";
const WORDS =
  "Start the signup review of this week's PRs. Ask me whether drafts count before going on.";
/** What the person says next, once the Bot has answered. */
const NEXT = "Drafts count too.";
/** What the Bot answers every run. */
const REPLY = "The signup review is under way.";

const channel: AgentChannel = {
  id: "samewords-channel",
  name: "Review Bot",
  agentIds: [BOT],
  threadId: "samewords-thread",
  active: true,
  lastMessageAt: "2027-01-01T10:00:00.000Z",
};

/** Every run asked for: the person's messages it carried, by id and words. */
let runs: { id: string; words: string }[][] = [];
/** The messages handed to the Bot for its next step, by the id the app gave each. */
let handed: { id: string; text: string }[] = [];
/** What the server answers a take-back: whether a step of the Bot's read the message. */
let takenBack: "read" | "returned" = "read";
/** The conversation's stored history, as a read of it answers: its newest page. */
let stored: Message[] = [];
/** How many times the conversation's history was read. */
let historyReads = 0;
/** Let the first run answer; until then it is still on its way. */
let releaseFirst: () => void = () => {};
let originalFetch: typeof fetch;

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function wordsOf(message: Message): string {
  const { content } = message as { content?: unknown };
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((part: { text?: unknown }) =>
        typeof part.text === "string" ? part.text : "",
      )
      .join("");
  return "";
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
      // This server takes a message typed mid-turn for the Bot's next step.
      if (url.pathname === "/api/v2/organizations/default/deployment")
        return NativeResponse.json({ midTurnMessages: true });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect")) return sse([]);
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname)) {
        historyReads += 1;
        return NativeResponse.json({ messages: stored });
      }
      if (
        method === "POST" &&
        url.pathname === conversationPath(channel.id, "/mid-turn-messages")
      ) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        const body = (await request.json()) as { id: string; text: string };
        handed.push(body);
        return NativeResponse.json(
          { message: { id: body.id, state: "waiting" } },
          { status: 202 },
        );
      }
      const withdraw = url.pathname.match(
        /\/mid-turn-messages\/([^/]+)\/withdraw$/,
      );
      if (method === "POST" && withdraw)
        return NativeResponse.json({
          message: {
            id: decodeURIComponent(withdraw[1] ?? ""),
            state: takenBack,
          },
        });
      if (url.pathname.endsWith("/run")) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        const body = JSON.parse(await request.text()) as RunAgentInput;
        const carried = body.messages
          .filter((message) => message.role === "user")
          .map((message) => ({ id: message.id, words: wordsOf(message) }));
        runs.push(carried);
        // The first run is still leaving until the test lets it answer.
        if (runs.length === 1)
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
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
            delta: REPLY,
          },
          { type: "TEXT_MESSAGE_END", messageId: `reply-${body.runId}` },
          { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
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
      return new NativeResponse(null, { status: 404 });
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});

beforeEach(() => {
  setCurrentOrganization("default");
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "sam",
    name: "Sam Lee",
    email: "sam@example.com",
  } as AuthenticatedUser);
});

afterEach(async () => {
  releaseFirst();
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
  runs = [];
  handed = [];
  stored = [];
  historyReads = 0;
  takenBack = "read";
  releaseFirst = () => {};
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The conversation just made by a Send on the screen before it, its first message handed on. */
function openJustStarted() {
  stashFirstMessage(channel.id, WORDS);
  return open();
}

/** The conversation opened, in this tab. */
function open() {
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat channel={channel} runtimeAgentId={BOT} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/** Whether `later` is drawn after `earlier`. */
function follows(earlier: Node, later: Node): boolean {
  return (
    (earlier.compareDocumentPosition(later) &
      Node.DOCUMENT_POSITION_FOLLOWING) !==
    0
  );
}

/** How many times the words are drawn as a sent message, the box and the queue not counted. */
function sentOnScreen(container: HTMLElement): number {
  // The box is empty once it has sent, so every match is a message drawn: sent, or still queued.
  const queued = container.querySelectorAll(
    "[aria-label^='Remove queued message']",
  ).length;
  return within(container).queryAllByText(WORDS).length - queued;
}

/** The first message leaves, and the same words are sent again while its run is still on its way. */
async function sendTwice() {
  const view = openJustStarted();
  await waitFor(() => expect(runs).toHaveLength(1), { timeout: 10_000 });
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = view.getByRole("textbox", { name: "Message" });
  await user.type(box, WORDS);
  await user.keyboard("{Enter}");
  // Out of the box, and handed to the Bot for its next step.
  await waitFor(() => expect(handed).toHaveLength(1), { timeout: 10_000 });
  expect(handed[0]?.text).toBe(WORDS);
  expect(box.textContent ?? "").not.toContain(WORDS);
  return view;
}

test("the same words sent again while the first is still leaving are a second message on screen, once the Bot has read them", async () => {
  const view = await sendTwice();
  // A step of the Bot's reads the second message; the turn ends.
  takenBack = "read";
  releaseFirst();
  // Both presses are on screen, each once, though the run this tab heard never carried the second.
  await waitFor(() => expect(sentOnScreen(view.container)).toBe(2), {
    timeout: 10_000,
  });
  await settleReactWork();
  expect(sentOnScreen(view.container)).toBe(2);
  // And the one the Bot read is never sent again.
  expect(runs).toHaveLength(1);
  // The conversation is read again for it, which brings it in its true place.
  const readsBefore = historyReads;
  await waitFor(() => expect(historyReads).toBeGreaterThan(readsBefore), {
    timeout: 10_000,
  });
});

test("what is said after the message the Bot read stays after it", async () => {
  const view = await sendTwice();
  takenBack = "read";
  releaseFirst();
  await waitFor(() => expect(sentOnScreen(view.container)).toBe(2), {
    timeout: 10_000,
  });
  // The next message, and its answer.
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(view.getByRole("textbox", { name: "Message" }), NEXT);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(runs).toHaveLength(2), { timeout: 10_000 });
  await waitFor(
    () => expect(view.getAllByText(REPLY).length).toBeGreaterThanOrEqual(2),
    { timeout: 10_000 },
  );
  await settleReactWork();
  // In the order they were said: the two presses, then the next message, then its answer.
  const [, read] = view.getAllByText(WORDS);
  const next = view.getByText(NEXT);
  const answer = view.getAllByText(REPLY).at(-1);
  expect(read).toBeDefined();
  expect(answer).toBeDefined();
  expect(follows(read as HTMLElement, next)).toBe(true);
  expect(follows(next, answer as HTMLElement)).toBe(true);
});

test("opened again on a page that doesn't hold the message the Bot read, it is not drawn at the bottom", async () => {
  const view = await sendTwice();
  takenBack = "read";
  releaseFirst();
  await waitFor(() => expect(sentOnScreen(view.container)).toBe(2), {
    timeout: 10_000,
  });
  const first = runs[0]?.at(-1);
  expect(first).toBeDefined();
  view.unmount();
  await settleReactWork();
  // Its newest page: the first message and its answer, the message the Bot read not on it.
  stored = [
    { id: first?.id ?? "", role: "user", content: WORDS },
    { id: "reply-stored", role: "assistant", content: REPLY },
  ];
  const readsBefore = historyReads;
  const again = open();
  await waitFor(() => expect(historyReads).toBeGreaterThan(readsBefore), {
    timeout: 10_000,
  });
  await waitFor(() => expect(again.queryAllByText(REPLY).length).toBe(1), {
    timeout: 10_000,
  });
  await settleReactWork();
  expect(sentOnScreen(again.container)).toBe(1);
});

test("the same words the Bot never read go as the next turn, once", async () => {
  const view = await sendTwice();
  takenBack = "returned";
  releaseFirst();
  await waitFor(() => expect(runs).toHaveLength(2), { timeout: 10_000 });
  await waitFor(() => expect(sentOnScreen(view.container)).toBe(2), {
    timeout: 10_000,
  });
  await settleReactWork();
  // One run for each press: the second carries the two messages, each once.
  expect(runs).toHaveLength(2);
  const ids = runs[1]?.map(({ id }) => id) ?? [];
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).toHaveLength(2);
  expect(sentOnScreen(view.container)).toBe(2);
});
