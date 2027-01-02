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
 * Found on staging: in a conversation just started, the person sent a message and then the same
 * words again at once. The second left the box and never showed, with nothing said; the Bot had read
 * both and answered once. Sent a couple of seconds apart, the second waited as Queued and went as
 * its own turn. ChatGPT, Claude and Gemini each show every message a person sends, the same words
 * twice included, and Claude Code shows a message typed while it works in the transcript where it
 * was taken in.
 *
 * The second press lands while the first is still leaving, so it is handed to the Bot for its next
 * step (lib/channels/mid-turn.ts). The server says a step read it, and, as on staging, the run this
 * tab heard never carried it. Everything else is real: the conversation screen, its box and queue,
 * the first message handed on by the screen that made the conversation (`stashFirstMessage`), the
 * hand-off, the take-back and the run requests.
 */

const NativeResponse = globalThis.Response;
const BOT = "samewords-bot";
const WORDS =
  "Start the signup review of this week's PRs. Ask me whether drafts count before going on.";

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
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: [] });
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
            delta: "The signup review is under way.",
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
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat channel={channel} runtimeAgentId={BOT} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/** How many times the words are drawn as a sent message, the box and the queue not counted. */
function sentOnScreen(container: HTMLElement): number {
  const transcript = container.querySelector(
    "[data-slot='conversation-transcript']",
  ) as HTMLElement | null;
  if (!transcript) return 0;
  const queued = transcript.querySelectorAll(
    "[aria-label^='Remove queued message']",
  ).length;
  return within(transcript).queryAllByText(WORDS).length - queued;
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
