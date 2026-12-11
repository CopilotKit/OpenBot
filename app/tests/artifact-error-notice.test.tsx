import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { z } from "zod";
import {
  ArtifactErrorNotice,
  NO_CONVERSATION,
  SEND_FAILED,
  SENT,
  tryFixingMessage,
} from "@/components/artifacts/error";
import { ChannelChat } from "@/components/channels/channel-chat";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { CopilotProvider } from "@/lib/copilot/provider";
import {
  GALLERY_COMPONENTS,
  type GalleryComponent,
} from "@/lib/copilot/gallery-registry";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import {
  answerBotAttention,
  answerBotsList,
  botOperationPath,
  botPath,
  lifecycleOf,
  lifecycleResponse,
} from "./bots-api";
import {
  ANNOUNCE_COMPONENTS_PATH,
  announcedResponse,
  botComponentsPath,
  botComponentsResponse,
  checkComponentPath,
  checkResponse,
} from "./components-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Try fixing, on an artifact whose page threw: it sends the error to the Bot as one new message in
 * the conversation, through the conversation's own send (the same `ask` a card's button uses), so
 * the Bot gets it as the person's next turn.
 *
 * End to end in the app: the real conversation, on the app's own CopilotKit provider, against a
 * runtime answering at its addresses as the real one does. The notice is drawn inside the
 * conversation by a card the Bot drew earlier, read back from the thread as a reload reads it.
 */

const BOT = "page-bot";
const channel: AgentChannel = {
  id: "page-channel",
  name: "Budget page",
  agentIds: [BOT],
  threadId: "page-thread",
  active: true,
  lastMessageAt: "2026-11-30T00:00:00.000Z",
};
const NativeResponse = globalThis.Response;

const ERROR = {
  message: "TypeError: Cannot read properties of undefined (reading 'map')",
  stack:
    "TypeError: Cannot read properties of undefined (reading 'map')\n    at Budget (page.tsx:12:18)\n    at renderWithHooks (react-dom.js:1:1)",
};
const ARTIFACT = {
  artifactId: "9f2c4e1a7b3d4c5e8f9a0b1c2d3e4f50",
  title: "Weekend budget",
  version: 3,
};

/** A card that shows the notice, as the artifact viewer draws it inside a conversation. */
const CARD: GalleryComponent = {
  name: "showArtifactProblem",
  title: "Artifact problem",
  kind: "card",
  summary: "Shows an artifact's error.",
  description: "Show an artifact's error.",
  parameters: z.object({ artifactId: z.string() }),
  Component: () => (
    <ArtifactErrorNotice
      artifactId={ARTIFACT.artifactId}
      conversationId={channel.id}
      error={ERROR}
      title={ARTIFACT.title}
      version={ARTIFACT.version}
    />
  ),
  confirmation: "The problem is on screen.",
};

/** The thread as stored: the person's ask, the Bot drawing the card, and the card's result. */
const HISTORY: Message[] = [
  { id: "ask", role: "user", content: "Make me a weekend budget page." },
  {
    id: "draw",
    role: "assistant",
    toolCalls: [
      {
        id: "call-card",
        type: "function",
        function: {
          name: CARD.name,
          arguments: JSON.stringify({ artifactId: ARTIFACT.artifactId }),
        },
      },
    ],
  },
  {
    id: "drawn",
    role: "tool",
    toolCallId: "call-card",
    content: "The problem is on screen.",
  },
  { id: "said", role: "assistant", content: "Here is your budget page." },
];

let runs: RunAgentInput[] = [];
let stored: Message[] = [];
let originalFetch: typeof fetch;
let originalSocket: typeof WebSocket;

class QuietSocket {
  static readonly OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  send() {}
  close() {}
}

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

async function serve(url: URL, request: Request): Promise<Response> {
  const path = url.pathname;
  if (
    /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/(activity|signal-busy)$/.test(
      path,
    )
  )
    return new NativeResponse(null, { status: 204 });
  const waiting = answerBotAttention(url, request, { bots: [] });
  if (waiting) return waiting;
  if (path === botOperationPath(BOT, "lifecycle"))
    return lifecycleResponse(lifecycleOf(BOT, {}));
  const bots = answerBotsList(url, request, {
    visible: [{ id: BOT, name: "Page Builder" }],
  });
  if (bots) return bots;
  if (path === botPath(BOT))
    return NativeResponse.json({
      bot: {
        id: BOT,
        name: "Page Builder",
        visibility: "public",
        canManage: true,
      },
    });
  if (path === ANNOUNCE_COMPONENTS_PATH) return announcedResponse();
  if (path === botComponentsPath(BOT))
    return botComponentsResponse([
      { name: CARD.name, description: CARD.description },
    ]);
  if (path === checkComponentPath(BOT, CARD.name))
    return checkResponse({ allowed: true });
  if (path === MY_CAPABILITIES_PATH)
    return NativeResponse.json({ capabilities: {}, enforced: false });
  if (path.endsWith("/info"))
    return NativeResponse.json({
      version: "fixture",
      agents: { [BOT]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect")) {
    const { threadId } = (await request.json()) as { threadId: string };
    return sse([
      { type: "RUN_STARTED", threadId, runId: "join" },
      { type: "MESSAGES_SNAPSHOT", messages: stored },
      { type: "RUN_FINISHED", threadId, runId: "join" },
    ]);
  }
  if (path.endsWith("/run")) {
    const body = RunAgentInputSchema.parse(await request.json());
    runs.push(body);
    const said = `reply-${body.runId}`;
    stored = [
      ...body.messages,
      { id: said, role: "assistant", content: "Fixed it in version 4." },
    ];
    return sse([
      { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
      { type: "TEXT_MESSAGE_START", messageId: said, role: "assistant" },
      {
        type: "TEXT_MESSAGE_CONTENT",
        messageId: said,
        delta: "Fixed it in version 4.",
      },
      { type: "TEXT_MESSAGE_END", messageId: said },
      { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
    ]);
  }
  if (path === `/api/threads/${channel.threadId}/messages`)
    return NativeResponse.json({ messages: stored });
  if (/^\/api\/plugins\/for\/[^/]+$/.test(path))
    return NativeResponse.json({ skills: [], tools: [] });
  if (
    /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/voice-sessions$/.test(
      path,
    )
  )
    return NativeResponse.json({ sessions: [], nextCursor: null });
  if (
    /^\/api\/v2\/organizations\/default\/people\/me\/approval-modes\/[^/]+$/.test(
      path,
    )
  )
    return NativeResponse.json({ asksEveryStep: false });
  return NativeResponse.json({ error: "Not found" }, { status: 404 });
}

beforeAll(() => {
  GALLERY_COMPONENTS.push(CARD);
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010" });
  originalFetch = globalThis.fetch;
  originalSocket = globalThis.WebSocket;
  globalThis.WebSocket = QuietSocket as unknown as typeof WebSocket;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://127.0.0.1:3010",
      );
      return serve(
        url,
        input instanceof Request ? input : new Request(url, init),
      );
    },
    { preconnect: () => undefined },
  );
});
beforeEach(() => {
  runs = [];
  stored = [...HISTORY];
  sessionStorage.clear();
  queryClient.clear();
  const summary: ChannelSummary = {
    ...channel,
    summary: null,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-11-30T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
  };
  queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
    pages: [{ channels: [summary], nextCursor: null }],
    pageParams: [""],
  });
});
afterEach(() => {
  cleanup();
});
afterAll(async () => {
  await settleReactWork();
  GALLERY_COMPONENTS.splice(GALLERY_COMPONENTS.indexOf(CARD), 1);
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalSocket;
  GlobalRegistrator.unregister();
});

function withApp(children: React.ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => children }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** The text of a message's content, whether it went as a string or as parts. */
function textOf(message: Message | undefined): string {
  const content = (message as { content?: unknown } | undefined)?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((part) => (part as { text?: string }).text ?? "")
      .join("");
  return "";
}

test("Try fixing sends the error to the Bot as one new message in the conversation, and says it went", async () => {
  const view = withApp(
    <CopilotProvider>
      <ChannelChat channel={channel} runtimeAgentId={BOT} />
    </CopilotProvider>,
  );
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const button = await view.findByRole(
    "button",
    { name: "Try fixing" },
    { timeout: 5000 },
  );
  // What the page threw is on the notice, its stack behind Show details.
  expect(view.getByLabelText("Error").textContent).toBe(ERROR.message);
  expect(view.queryByLabelText("Stack")).toBeNull();
  await user.click(view.getByRole("button", { name: "Show details" }));
  expect(view.getByLabelText("Stack").textContent).toBe(ERROR.stack);

  await user.click(button);
  await waitFor(() => expect(runs).toHaveLength(1), { timeout: 5000 });
  await view.findByText(SENT, undefined, { timeout: 5000 });
  await waitFor(
    () =>
      expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
    { timeout: 5000 },
  );
  await settleReactWork();

  const run = runs[0];
  const sent = run?.messages.at(-1);
  expect(sent?.role).toBe("user");
  const expected = tryFixingMessage({ ...ARTIFACT, error: ERROR });
  expect(textOf(sent)).toBe(expected);
  // The message names the artifact and its version, and carries the error whole in a code block.
  expect(expected).toBe(
    [
      `Please fix “Weekend budget” (version 3, id ${ARTIFACT.artifactId}). It shows this error when it runs:`,
      "",
      "```text",
      ERROR.stack,
      "```",
    ].join("\n"),
  );
  // The history went with it, unchanged: one new message, nothing else.
  expect(run?.messages.slice(0, HISTORY.length).map((m) => m.id)).toEqual(
    HISTORY.map((m) => m.id),
  );
  expect(run?.messages).toHaveLength(HISTORY.length + 1);
  // And the person sees it in the conversation, as a message of their own, with the Bot's answer.
  await view.findByText("Fixed it in version 4.", undefined, {
    timeout: 5000,
  });
  expect(view.queryByRole("button", { name: "Try fixing" })).toBeNull();
  expect(runs).toHaveLength(1);
});

test("a send that fails says so and can be tried again; a second press while sending sends nothing more", async () => {
  const sends: string[] = [];
  let fail = true;
  let release: () => void = () => {};
  const view = withApp(
    <ArtifactErrorNotice
      {...ARTIFACT}
      conversationId={channel.id}
      error={ERROR}
      onTryFixing={async (message) => {
        sends.push(message);
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        if (fail) throw new Error("Offline");
      }}
    />,
  );
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await view.findByRole("button", { name: "Try fixing" }));
  const sending = await view.findByRole("button", { name: "Sending…" });
  expect(sending.hasAttribute("disabled")).toBe(true);
  await user.click(sending);
  release();
  expect((await view.findByRole("alert")).textContent).toBe(SEND_FAILED);
  expect(sends).toHaveLength(1);

  fail = false;
  await user.click(view.getByRole("button", { name: "Try fixing" }));
  release();
  await view.findByText(SENT);
  expect(view.queryByRole("alert")).toBeNull();
  expect(sends).toEqual([
    tryFixingMessage({ ...ARTIFACT, error: ERROR }),
    tryFixingMessage({ ...ARTIFACT, error: ERROR }),
  ]);
});

test("a new error starts the notice over", async () => {
  const view = withApp(
    <ArtifactErrorNotice
      {...ARTIFACT}
      conversationId={channel.id}
      error={ERROR}
      onTryFixing={() => undefined}
    />,
  );
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await view.findByRole("button", { name: "Try fixing" }));
  await view.findByText(SENT);
  view.rerender(
    <QueryClientProvider client={queryClient}>
      <ArtifactErrorNotice
        {...ARTIFACT}
        conversationId={channel.id}
        error={{ message: "ReferenceError: total is not defined" }}
        onTryFixing={() => undefined}
      />
    </QueryClientProvider>,
  );
  await view.findByRole("button", { name: "Try fixing" });
  expect(view.getByLabelText("Error").textContent).toBe(
    "ReferenceError: total is not defined",
  );
  expect(view.queryByRole("button", { name: "Show details" })).toBeNull();
});

test("outside a conversation, with nowhere to send it, the notice says where to ask", async () => {
  const view = withApp(
    <ArtifactErrorNotice
      {...ARTIFACT}
      conversationId={channel.id}
      error={ERROR}
    />,
  );
  await view.findByText(NO_CONVERSATION);
  expect(view.queryByRole("button", { name: "Try fixing" })).toBeNull();
});

test("an error with backticks in it can't close the code block it is sent in", () => {
  const message = tryFixingMessage({
    artifactId: "a1",
    version: null,
    error: { message: "SyntaxError: Unexpected token ```js" },
  });
  expect(message).toBe(
    [
      "Please fix this artifact (id a1). It shows this error when it runs:",
      "",
      "````text",
      "SyntaxError: Unexpected token ```js",
      "````",
    ].join("\n"),
  );
});
