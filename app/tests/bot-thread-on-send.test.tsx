import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BotChatTranscript } from "@/components/channels/bot-chat-transcript";
import { botThreadKey, useBotThread } from "@/lib/copilot/bot-thread";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * OPENING A BOT'S CHAT MAKES NOTHING; THE FIRST MESSAGE NAMES ITS THREAD.
 *
 * Opening a Bot's page (/bot) with no thread remembered for it minted one (POST
 * /conversation-threads) as the page mounted, before the person had said anything, and again on
 * every visit to a Bot nobody then spoke to. ChatGPT and Claude make a conversation when its first
 * message is sent; a request a person's interaction causes belongs in that interaction's handler,
 * never in an Effect (react.dev, "You Might Not Need an Effect"). Now opening reads only: a
 * remembered thread is checked (a GET), and with none the chat is empty and ready. The first send
 * mints the thread once, then the message goes in it; a reload uses the remembered thread.
 *
 * Drawn as /bot draws it (routes/_authed/_app/bot.tsx): `useBotThread`, and `BotChatTranscript`
 * keyed on the conversation, with CopilotKit's real provider, packaged chat and HTTP agent. This
 * plays OpenBot at the HTTP boundary: the API's thread routes and the runtime's info, connect and
 * run, each request recorded as it was sent.
 */

const NativeResponse = globalThis.Response;
const ORGANIZATION = "/api/v2/organizations/default";
const THREADS = `${ORGANIZATION}/conversation-threads`;
const MINTED = "0f3a9c21-7b44-8e10-9a6d-2c5e8f1b3d70";
const SECOND = "0f3a9c21-7b44-8e10-9a6d-77aa00bb11cc";
const ANSWER = "Hello from the Bot.";

const originalFetch = globalThis.fetch;
/** Every request the page sent to the API (not the runtime), as `METHOD path`. */
const sent: string[] = [];
/** The thread each run, and each read of a thread's history, was in. */
let runs: string[] = [];
let reads: string[] = [];
/** The ids the server mints, in order. */
let mints: string[] = [];

const sse = (events: unknown[]) =>
  new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

async function answer(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === "/api/copilotkit/info")
    return NativeResponse.json({
      version: "fixture",
      agents: { bot: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  const runtime = path.match(/^\/api\/copilotkit\/agent\/bot\/(run|connect)$/);
  if (runtime) {
    const input = RunAgentInputSchema.parse(await request.json());
    // A new thread has no history to read back.
    if (runtime[1] === "connect") {
      reads.push(input.threadId);
      return sse([]);
    }
    runs.push(input.threadId);
    const ids = { threadId: input.threadId, runId: input.runId };
    const messageId = `reply-${input.runId}`;
    return sse([
      { type: "RUN_STARTED", ...ids },
      { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId, delta: ANSWER },
      { type: "TEXT_MESSAGE_END", messageId },
      { type: "RUN_FINISHED", ...ids },
    ]);
  }
  sent.push(`${request.method} ${path}`);
  if (request.method === "POST" && path === THREADS) {
    const threadId = mints.shift() ?? crypto.randomUUID();
    return NativeResponse.json(
      { threadId, liveThreadId: threadId },
      { status: 201 },
    );
  }
  const check = path.match(new RegExp(`^${THREADS}/([^/]+)$`));
  if (request.method === "GET" && check)
    return NativeResponse.json({ known: true, liveThreadId: check[1] });
  throw new Error(`Unexpected fixture request: ${request.method} ${path}`);
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      answer(
        input instanceof Request
          ? input
          : new Request(new URL(String(input), "http://localhost/"), init),
      ),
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
  localStorage.clear();
  sent.length = 0;
  runs = [];
  reads = [];
  mints = [];
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The Bot's page, wired as /bot wires its conversation. */
function BotPage() {
  const thread = useBotThread("bot");
  return (
    <>
      <button onClick={thread.startNew} type="button">
        New conversation
      </button>
      {thread.resolved ? (
        <BotChatTranscript
          agentId="bot"
          key={`bot:${thread.conversation}`}
          onFirstSend={thread.ensureThread}
          threadId={thread.threadId}
        />
      ) : null}
    </>
  );
}

function open() {
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <BotPage />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

type View = ReturnType<typeof open>;

/** The packaged chat's composer: its one text box, and its send button (named only in a browser). */
async function send(view: View, text: string) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox");
  await user.clear(box);
  await user.type(box, text);
  await user.click(view.getByTestId("copilot-send-button"));
}

const writes = () => sent.filter((request) => !request.startsWith("GET "));
const settled = () => new Promise((resolve) => setTimeout(resolve, 150));

test("opening a Bot's chat with nothing remembered sends no write; the first send names the thread once, then goes in it", async () => {
  mints = [MINTED];
  const view = open();

  // Open, empty and ready: nothing written, nothing remembered, nothing run.
  await view.findByRole("textbox");
  await settled();
  expect(writes()).toEqual([]);
  expect(localStorage.getItem(botThreadKey("bot"))).toBeNull();
  expect(runs).toEqual([]);

  await send(view, "Hello");
  // One mint, and the message went in the thread it named.
  await waitFor(() => expect(runs).toEqual([MINTED]));
  expect(writes()).toEqual([`POST ${THREADS}`]);
  expect(localStorage.getItem(botThreadKey("bot"))).toBe(MINTED);
  await view.findByText(ANSWER);
  expect(view.getByText("Hello")).toBeTruthy();

  // The next message goes in the same thread, with no second mint.
  await send(view, "And again");
  await waitFor(() => expect(runs).toEqual([MINTED, MINTED]));
  expect(writes()).toEqual([`POST ${THREADS}`]);
});

test("a reload uses the remembered thread: it is checked and read, and nothing is minted", async () => {
  localStorage.setItem(botThreadKey("bot"), MINTED);
  const view = open();

  await view.findByRole("textbox");
  await waitFor(() => expect(reads).toEqual([MINTED]));
  expect(sent).toEqual([`GET ${THREADS}/${MINTED}`]);

  await send(view, "Still there?");
  await waitFor(() => expect(runs).toEqual([MINTED]));
  expect(writes()).toEqual([]);
});

test("New conversation opens an empty one and makes nothing; its first send names its thread", async () => {
  localStorage.setItem(botThreadKey("bot"), MINTED);
  mints = [SECOND];
  const view = open();
  await waitFor(() => expect(reads).toEqual([MINTED]));

  await userEvent
    .setup({ document: view.container.ownerDocument })
    .click(view.getByRole("button", { name: "New conversation" }));
  await view.findByRole("textbox");
  await settled();
  expect(writes()).toEqual([]);
  // Forgotten, so a reload before the first send opens the new conversation too.
  expect(localStorage.getItem(botThreadKey("bot"))).toBeNull();

  await send(view, "Fresh start");
  await waitFor(() => expect(runs).toEqual([SECOND]));
  expect(writes()).toEqual([`POST ${THREADS}`]);
  expect(localStorage.getItem(botThreadKey("bot"))).toBe(SECOND);
});
