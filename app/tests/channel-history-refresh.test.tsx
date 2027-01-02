import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider, useCopilotKit } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { taskReportMessageId } from "@openbot/shared/orchestration";
import {
  focusManager,
  type InfiniteData,
  onlineManager,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { z } from "zod";
import {
  ChannelChat,
  NEWS_RETRY_DELAYS_MS,
} from "@/components/channels/channel-chat";
import { stashFirstMessage } from "@/components/channels/transcript-messages";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { applyChannelEvent } from "@/lib/channels/use-channel-events";
import { generativeUiProviderOptions, OPENBOT_UI } from "@/lib/copilot/a2ui";
import { forgetTranscripts } from "@/lib/copilot/kept-transcripts";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import { signedInForEachTest } from "./signed-in";

// Somebody signed in: what the page keeps of theirs is kept as theirs (tests/signed-in.ts).
signedInForEachTest();

type ChannelCache = InfiniteData<ChannelPage>;
/**
 * What the app sends to record activity, as the API reads it: the Bot is `botId`. The socket
 * announces the same activity with the Bot as `agentId`, which is how it is kept here.
 */
const ActivityRequestSchema = z
  .object({
    botId: z.string().nullable(),
    at: z.string(),
    text: z.string(),
  })
  .strict()
  .transform(({ botId, ...rest }) => ({ agentId: botId, ...rest }));
type ActivityRequest = z.infer<typeof ActivityRequestSchema>;
const NativeResponse = globalThis.Response;
const channel: AgentChannel = {
  id: "refresh-channel",
  name: "Refresh test",
  agentIds: ["refresh-bot"],
  threadId: "refresh-thread",
  active: true,
  lastMessageAt: "2026-09-09T00:00:00.000Z",
};
const initial = {
  id: "initial",
  role: "assistant",
  content: "Stored opening",
} satisfies Message;
const fresh = {
  id: "fresh",
  role: "assistant",
  content: "Fresh stored reply",
} satisfies Message;
const local: Message = {
  id: "local",
  role: "user",
  content: "Local message stays",
};
const broken = { id: "broken", role: "user", content: null };
const unavailable =
  "Couldn't load earlier messages. You can keep using this conversation.";
const oneHole =
  "One earlier message couldn't be read, so it isn't shown. Everything else is here.";
let originalFetch: typeof fetch;
let history: (threadId: string) => Promise<Response>;
let historyReads: string[];
/** The address of each history read, for what it asked after. */
let historyAsked: URL[] = [];
let gatewaySnapshot: readonly Message[] = [];
let runRequests: { path: string; input: RunAgentInput }[] = [];
let activityRequests: ActivityRequest[] = [];
let runEvents: (input: RunAgentInput) => unknown[];
/** A run's response as it streams, when a test holds part of it back. */
let runStream: ((input: RunAgentInput) => Response) | null = null;
let core: ReturnType<typeof useCopilotKit>["copilotkit"] | undefined;
/** When the conversation's own read says it was last spoken in. */
let saidAt: string | null = channel.lastMessageAt;
/** How many times the conversation's own read was asked. */
let conversationReads = 0;

function CoreProbe() {
  core = useCopilotKit().copilotkit;
  return null;
}
function stored(messages: unknown[]) {
  return NativeResponse.json({ messages });
}
function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    {
      headers: { "content-type": "text/event-stream" },
    },
  );
}

beforeAll(() => {
  GlobalRegistrator.register();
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
      if (url.pathname === botGrantsPath("refresh-bot"))
        return botGrantsResponse();
      // What the Bot's runs are offered is read from these, as the server answers them.
      if (url.pathname === botPath("refresh-bot"))
        return NativeResponse.json({
          bot: { id: "refresh-bot", visibility: "public", canManage: true },
        });
      if (url.pathname === botComponentsPath("refresh-bot"))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: {
            "refresh-bot": { description: "Fixture", capabilities: {} },
          },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect"))
        return sse([
          { type: "RUN_STARTED", threadId: channel.threadId, runId: "join" },
          { type: "MESSAGES_SNAPSHOT", messages: gatewaySnapshot },
          { type: "RUN_FINISHED", threadId: channel.threadId, runId: "join" },
        ]);
      if (url.pathname.endsWith("/run")) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        const body = RunAgentInputSchema.parse(await request.json());
        runRequests.push({ path: url.pathname, input: body });
        return runStream ? runStream(body) : sse(runEvents(body));
      }
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/activity$/.test(
          url.pathname,
        )
      ) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        activityRequests.push(
          ActivityRequestSchema.parse(await request.json()),
        );
        return new NativeResponse(null, { status: 204 });
      }
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/signal-busy$/.test(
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
      // The conversation's own read, which says when it was last spoken in (`catch-up.ts`).
      if (
        url.pathname ===
        `/api/v2/organizations/default/conversations/${channel.id}`
      ) {
        conversationReads += 1;
        const { agentIds, ...rest } = channel;
        return NativeResponse.json({
          conversation: { ...rest, botIds: agentIds, lastMessageAt: saidAt },
        });
      }
      const match = url.pathname.match(/\/threads\/([^/]+)\/messages$/);
      if (match) {
        const threadId = match[1];
        if (!threadId) throw new Error("Missing fixture thread id");
        historyReads.push(threadId);
        historyAsked.push(url);
        return history(threadId);
      }
      throw new Error(`Unexpected fixture request: ${url.pathname}`);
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
  core = undefined;
  saidAt = channel.lastMessageAt;
  conversationReads = 0;
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function tree(selected: AgentChannel, generativeUi = false) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider
        runtimeUrl="http://localhost/api/copilotkit"
        {...generativeUiProviderOptions(generativeUi)}
      >
        <CoreProbe />
        <ChannelChat channel={selected} runtimeAgentId="refresh-bot" />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}
function cacheChannel(
  selected: AgentChannel,
  activity: ActivityFixture | null = null,
) {
  const summary: ChannelSummary = {
    ...selected,
    summary: null,
    lastMessage: activity?.text ?? null,
    lastMessageAgentId:
      activity === null
        ? "refresh-bot"
        : activity.agentId === undefined
          ? "refresh-bot"
          : activity.agentId,
    lastMessageAt: activity?.at ?? selected.lastMessageAt,
    ...(activity?.notice ? { lastMessageIsNotice: true } : {}),
    createdAt: "2026-09-09T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
  };
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [{ channels: [summary], nextCursor: null }],
    pageParams: [""],
  });
}
function mounting(
  read: typeof history = async () => stored([initial]),
  snapshot: readonly Message[] = [],
  cachedActivity: ActivityFixture | null = null,
  generativeUi = false,
  /** False: the conversation list hasn't loaded when the conversation opens, as on a reload. */
  listed = true,
) {
  historyReads = [];
  historyAsked = [];
  gatewaySnapshot = snapshot;
  runRequests = [];
  activityRequests = [];
  runStream = null;
  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];
  history = read;
  if (listed) cacheChannel(channel, cachedActivity);
  return render(tree(channel, generativeUi));
}
async function mounted() {
  const view = mounting();
  await view.findByText("Stored opening");
  return view;
}

/**
 * A trip form a Bot drew, as its conversation stores it: a committed surface activity whose operations
 * carry the A2UI version they were written in.
 */
function tripForm(version: string) {
  return {
    id: "channel-trip-form",
    role: "activity",
    activityType: "generative-ui-surface",
    content: {
      surfaceId: "trip",
      target: "chat",
      catalogId: OPENBOT_UI.id,
      status: "ready",
      rejected: [],
      operations: [
        {
          version,
          createSurface: {
            surfaceId: "trip",
            catalogId: OPENBOT_UI.id,
            dataModel: { destination: "Paris" },
          },
        },
        {
          version,
          updateComponents: {
            surfaceId: "trip",
            components: [
              {
                id: "root",
                component: "Column",
                children: ["destination", "confirm"],
              },
              {
                id: "destination",
                component: "TextField",
                label: "Destination",
                value: { "@path": "/destination" },
              },
              {
                id: "confirm",
                component: "Button",
                label: "Confirm trip",
                onClick: {
                  event: {
                    name: "confirm_trip",
                    context: { destination: { "@path": "/destination" } },
                  },
                },
              },
            ],
          },
        },
      ],
    },
  } satisfies Message;
}

test("the onboarding seed sends the run ID reserved for its first message", async () => {
  const run = {
    runId: "4c50498e-fa83-4d97-8573-2979ec41318d",
    onboardingAttemptId: "8ed526aa-3c6e-4932-929f-82ebdd655072",
    onboardingVersion: "split_v1",
  };
  stashFirstMessage(channel.id, "Plan my week", [], undefined, run);
  mounting(async () => stored([]));
  await waitFor(() => expect(runRequests).toHaveLength(1));
  expect(runRequests[0]?.input).toMatchObject({
    runId: run.runId,
    threadId: channel.threadId,
    forwardedProps: { openbotOnboarding: run },
    messages: [
      expect.objectContaining({ role: "user", content: "Plan my week" }),
    ],
  });
});

test("generated UI actions run the actual channel agent and thread with edited values", async () => {
  const activity = tripForm("1.0");
  const view = mounting(async () => stored([activity]), [activity], null, true);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const destination = await view.findByRole("textbox", { name: "Destination" });
  await user.clear(destination);
  await user.type(destination, "Kyoto");
  await user.click(view.getByRole("button", { name: "Confirm trip" }));
  await waitFor(() => expect(runRequests).toHaveLength(1));
  expect(runRequests[0]?.path).toBe("/api/copilotkit/agent/refresh-bot/run");
  expect(runRequests[0]?.input.threadId).toBe(channel.threadId);
  expect(runRequests[0]?.input.messages.at(-1)).toMatchObject({
    role: "user",
    content: "Confirm trip\n\ndestination: Kyoto",
  });
  expect(runRequests[0]?.input.forwardedProps).toMatchObject({
    copilotkit: {
      ui: {
        metadata: {
          extensions: {
            copilotkit_transport: "tool",
            copilotkit_action: {
              action: {
                name: "confirm_trip",
                surfaceId: "trip",
                sourceComponentId: "confirm",
                context: { destination: "Kyoto" },
              },
            },
          },
        },
      },
    },
  });
});
/*
 * CopilotKit 1.83 wrote A2UI 1.0's version as "v1.0", and every interface a Bot drew on it is stored
 * that way. 1.84 reads only "1.0" (CopilotKit #8155), so a conversation from before the upgrade lost
 * its interfaces when it was reopened, and the next run in it took them away again.
 */
test("an interface a Bot drew before the upgrade draws when its conversation is reopened, and stays through the next run", async () => {
  const activity = tripForm("v1.0");
  const view = mounting(async () => stored([activity]), [activity], null, true);
  const destination = await view.findByRole("textbox", { name: "Destination" });
  expect((destination as HTMLInputElement).value).toBe("Paris");

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(view.getByRole("button", { name: "Confirm trip" }));
  await waitFor(() => expect(runRequests).toHaveLength(1));
  await waitFor(() => expect(currentAgent().isRunning).toBe(false));
  expect(
    (view.getByRole("textbox", { name: "Destination" }) as HTMLInputElement)
      .value,
  ).toBe("Paris");
});
function currentAgent(selected = channel) {
  const agent = core?.getAgent(`channel:${selected.id}`);
  if (!agent) throw new Error("Mounted channel agent is not registered");
  return agent;
}
type ActivityFixture = {
  agentId?: string | null;
  text?: string;
  at?: string;
  /** The server says the line is a notice, not a message. */
  notice?: true;
};

async function announce(
  at: number,
  selected = channel,
  activity: ActivityFixture = {},
) {
  await act(async () => {
    queryClient.setQueryData<ChannelCache>(channelKeys.list(), (cache) => {
      if (!cache) throw new Error("No mounted channel cache");
      const patched = applyChannelEvent(cache, {
        channelId: selected.id,
        lastMessage: activity.text ?? "Bot announced a turn",
        lastMessageAgentId:
          activity.agentId === undefined ? "refresh-bot" : activity.agentId,
        lastMessageAt:
          activity.at ?? `2026-09-09T00:00:${String(at).padStart(2, "0")}.000Z`,
        ...(activity.notice ? { lastMessageIsNotice: true } : {}),
      });
      if (patched === "unknown")
        throw new Error("Announced channel missing from cache");
      return patched;
    });
  });
}
function delayedResponse() {
  let resolve: (response: Response) => void = () => {
    throw new Error("Response not initialized");
  };
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Real provider, ChannelChat, history reader, and query cache; only the HTTP boundary is synthetic.
test.each([
  { name: "partial gateway snapshot", snapshot: [initial] },
  { name: "empty gateway snapshot", snapshot: [] },
])(
  "a failed mount restore warns over $name and after a same-thread send",
  async ({ snapshot }) => {
    const view = mounting(
      async () => new NativeResponse("failed", { status: 500 }),
      snapshot,
    );
    // Said once the retries a failed read on opening gets have failed too.
    await view.findByText(unavailable, {}, { timeout: 6000 });
    if (snapshot.length > 0)
      expect(view.getByText(initial.content)).toBeTruthy();
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.type(
      view.getByRole("textbox", { name: "Message" }),
      "Later local turn",
    );
    await user.click(view.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(runRequests).toHaveLength(1));
    expect(runRequests[0]?.path).toBe("/api/copilotkit/agent/refresh-bot/run");
    expect(runRequests[0]?.input.threadId).toBe(channel.threadId);
    expect(runRequests[0]?.input.messages.slice(0, snapshot.length)).toEqual([
      ...snapshot,
    ]);
    expect(runRequests[0]?.input.messages.at(-1)).toMatchObject({
      role: "user",
      content: "Later local turn",
    });
    expect(view.getByText(unavailable)).toBeTruthy();
    expect(view.queryByText(/different CopilotKit project/)).toBeNull();
  },
);

test("a finished run without new assistant text does not report a prior assistant as new activity", async () => {
  const priorReply = {
    id: "prior-run-reply",
    role: "assistant",
    content: "Earlier answer",
  } satisfies Message;
  const view = mounting(async () => stored([initial]), [initial]);
  await view.findByText(initial.content);
  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    {
      type: "TEXT_MESSAGE_START",
      messageId: priorReply.id,
      role: "assistant",
    },
    {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: priorReply.id,
      delta: priorReply.content,
    },
    { type: "TEXT_MESSAGE_END", messageId: priorReply.id },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Ask for the first answer",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(priorReply.content);
  await waitFor(() =>
    expect(
      activityRequests.filter(
        (activity) =>
          activity.agentId === "refresh-bot" &&
          activity.text === priorReply.content,
      ),
    ).toHaveLength(1),
  );

  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Ask for a no-text follow-up",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(runRequests).toHaveLength(2));
  await new Promise((resolve) => setTimeout(resolve, 1000));

  expect(
    activityRequests.filter(
      (activity) =>
        activity.agentId === "refresh-bot" &&
        activity.text === priorReply.content,
    ),
  ).toHaveLength(1);
});

test("a finished run with new assistant text still reports that assistant text as activity", async () => {
  const reply = {
    id: "current-run-reply",
    role: "assistant",
    content: "Current run answer",
  } satisfies Message;
  const view = mounting(async () => stored([initial]), [initial]);
  await view.findByText(initial.content);
  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "TEXT_MESSAGE_START", messageId: reply.id, role: "assistant" },
    {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: reply.id,
      delta: reply.content,
    },
    { type: "TEXT_MESSAGE_END", messageId: reply.id },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Ask for current answer",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(reply.content);
  await waitFor(() =>
    expect(
      activityRequests.some(
        (activity) =>
          activity.agentId === "refresh-bot" && activity.text === reply.content,
      ),
    ).toBe(true),
  );
});

test("a same-tab activity echo does not append a lagging durable partial beside the completed local reply", async () => {
  const fullReply = {
    id: "streamed-full-reply",
    role: "assistant",
    content: "I can answer this fully from the live run.",
  } satisfies Message;
  const partialEcho = {
    id: "durable-lagging-partial",
    role: "assistant",
    content: "I can answer this fully",
  } satisfies Message;
  const view = mounting(async () => stored([initial]), [initial]);
  await view.findByText(initial.content);
  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    {
      type: "TEXT_MESSAGE_START",
      messageId: fullReply.id,
      role: "assistant",
    },
    {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: fullReply.id,
      delta: fullReply.content,
    },
    { type: "TEXT_MESSAGE_END", messageId: fullReply.id },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Ask for live answer",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(fullReply.content);
  await waitFor(() =>
    expect(
      activityRequests.some(
        (activity) =>
          activity.agentId === "refresh-bot" &&
          activity.text === fullReply.content,
      ),
    ).toBe(true),
  );
  const selfActivity = activityRequests.find(
    (activity) =>
      activity.agentId === "refresh-bot" && activity.text === fullReply.content,
  );
  if (!selfActivity) throw new Error("Missing self-reported Bot activity");
  history = async () => stored([initial, partialEcho]);
  await announce(1, channel, selfActivity);
  expect(historyReads).toHaveLength(1);

  expect(view.getByText(fullReply.content)).toBeTruthy();
  expect(view.queryByText(partialEcho.content)).toBeNull();
  expect(currentAgent().messages.map((message) => message.id)).toContain(
    fullReply.id,
  );
  expect(currentAgent().messages.map((message) => message.id)).not.toContain(
    partialEcho.id,
  );
});

/*
 * AN ANSWER STREAMED UNDER ONE ID AND HANDED BACK IN THE RUN'S SNAPSHOT UNDER ANOTHER IS SHOWN ONCE.
 * LlamaIndex's AG-UI adapter (llama-index-protocols-ag-ui 0.5.0, agent.py: `resp_id = uuid4()` for
 * the stream, and utils.py's `llama_index_message_to_ag_ui_message` minting a fresh id for the reply
 * in every snapshot) streams its answer as chunks and then ends the run with a MESSAGES_SNAPSHOT that
 * holds the same words under a new id. AG-UI's snapshot is the whole set of the roles it carries:
 * the copies it repeats replace the client's, and the ones it leaves out are removed
 * (docs.ag-ui.com/concepts/events, MessagesSnapshot). So the streamed copy is gone from the
 * conversation, and the store, which compacts the thread's events the same way, drops it too once
 * it has read that far. FOUND IN THE STOCK AG-UI CONFORMANCE SUITE: a read of the stored thread taken
 * while the store was still part way through the stream held the streamed copy half written, the
 * merge added it as a message the screen did not have, and the full answer sat over a second, cut-off
 * copy of itself ("Order 4471 was shipp") until the conversation was opened again.
 */
test("an answer a run's snapshot handed back under a new id is shown once, even when a lagging read of the store still holds the streamed copy", async () => {
  const words =
    "Order 4471 was shipped with Parcelway, tracking number PW-88213. You have 42 packets of Moonglow tomato in stock. Over.";
  const streamedId = "streamed-reply";
  const snapshotId = "snapshot-reply";
  const view = mounting(async () => stored([initial]), [initial]);
  await view.findByText(initial.content);
  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    {
      type: "TEXT_MESSAGE_CHUNK",
      messageId: streamedId,
      role: "assistant",
      delta: words.slice(0, 20),
    },
    {
      type: "TEXT_MESSAGE_CHUNK",
      messageId: streamedId,
      role: "assistant",
      delta: words.slice(20),
    },
    {
      type: "MESSAGES_SNAPSHOT",
      messages: [
        ...input.messages,
        { id: snapshotId, role: "assistant", content: words },
      ],
    },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Look up both at once",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(words);
  await waitFor(() => expect(currentAgent().isRunning).toBe(false));
  const sent = runRequests[0]?.input.messages ?? [];

  // The store, a beat behind: it has read the stream part way, and not yet the snapshot.
  history = async () =>
    stored([
      ...sent,
      { id: streamedId, role: "assistant", content: words.slice(0, 20) },
    ]);
  await announce(5, channel, { text: words });
  await waitFor(() => expect(historyReads.length).toBeGreaterThan(1));
  await new Promise((resolve) => setTimeout(resolve, 300));

  expect(view.getAllByText(words)).toHaveLength(1);
  expect(view.queryByText(words.slice(0, 20))).toBeNull();
  expect(
    currentAgent()
      .messages.filter((message) => message.role === "assistant")
      .map((message) => message.id),
  ).toEqual([initial.id, snapshotId]);
});

test("a same-timestamp different activity after a self echo still refreshes durable history", async () => {
  const fullReply = {
    id: "local-live-reply",
    role: "assistant",
    content: "Local reply already rendered",
  } satisfies Message;
  const relayed = {
    id: "same-time-relayed-reply",
    role: "assistant",
    content: "Same timestamp relayed reply",
  } satisfies Message;
  const view = mounting(async () => stored([initial]), [initial]);
  await view.findByText(initial.content);
  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    {
      type: "TEXT_MESSAGE_START",
      messageId: fullReply.id,
      role: "assistant",
    },
    {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: fullReply.id,
      delta: fullReply.content,
    },
    { type: "TEXT_MESSAGE_END", messageId: fullReply.id },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Ask before same-time relay",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(fullReply.content);
  await waitFor(() =>
    expect(
      activityRequests.some(
        (activity) =>
          activity.agentId === "refresh-bot" &&
          activity.text === fullReply.content,
      ),
    ).toBe(true),
  );
  const selfActivity = activityRequests.find(
    (activity) =>
      activity.agentId === "refresh-bot" && activity.text === fullReply.content,
  );
  if (!selfActivity) throw new Error("Missing self-reported Bot activity");

  await announce(1, channel, selfActivity);
  expect(historyReads).toHaveLength(1);
  history = async () => stored([initial, relayed]);
  await announce(1, channel, {
    ...selfActivity,
    agentId: "relay-bot",
    text: "Different same-time relay",
  });

  await view.findByText(relayed.content);
  expect(historyReads).toHaveLength(2);
  expect(currentAgent().messages.map((message) => message.id)).toContain(
    relayed.id,
  );
});

test.each([
  { name: "different timestamp", override: { at: "2026-09-09T00:00:10.000Z" } },
  {
    name: "different text",
    override: { text: "A different Bot-authored update" },
  },
  { name: "different agent", override: { agentId: "relay-bot" } },
])(
  "a $name activity after a self report still refreshes durable history",
  async ({ override }) => {
    const fullReply = {
      id: "local-live-reply",
      role: "assistant",
      content: "Local reply already rendered",
    } satisfies Message;
    const relayed = {
      id: "relayed-durable-reply",
      role: "assistant",
      content: "Relayed durable reply",
    } satisfies Message;
    const view = mounting(async () => stored([initial]), [initial]);
    await view.findByText(initial.content);
    runEvents = (input) => [
      { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
      {
        type: "TEXT_MESSAGE_START",
        messageId: fullReply.id,
        role: "assistant",
      },
      {
        type: "TEXT_MESSAGE_CONTENT",
        messageId: fullReply.id,
        delta: fullReply.content,
      },
      { type: "TEXT_MESSAGE_END", messageId: fullReply.id },
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ];

    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.type(
      view.getByRole("textbox", { name: "Message" }),
      "Ask before relay",
    );
    await user.click(view.getByRole("button", { name: "Send message" }));
    await view.findByText(fullReply.content);
    await waitFor(() =>
      expect(
        activityRequests.some(
          (activity) =>
            activity.agentId === "refresh-bot" &&
            activity.text === fullReply.content,
        ),
      ).toBe(true),
    );
    const selfActivity = activityRequests.find(
      (activity) =>
        activity.agentId === "refresh-bot" &&
        activity.text === fullReply.content,
    );
    if (!selfActivity) throw new Error("Missing self-reported Bot activity");

    history = async () => stored([initial, relayed]);
    await announce(1, channel, { ...selfActivity, ...override });
    await view.findByText(relayed.content);
    expect(historyReads).toHaveLength(2);
    expect(currentAgent().messages.map((message) => message.id)).toContain(
      relayed.id,
    );
  },
);

/*
 * A task the Bot handed off finishes while the person's own turn is still reaching this tab: the
 * server says the task's result in the conversation the moment the turn lets go of it, and tells the
 * roster, before the last of the turn's events has arrived here. The result is in the stored thread,
 * and it must be on screen once the turn is over, not only after a reload.
 */
test("a task's result said while this tab's own turn is still ending stays on screen after the turn ends", async () => {
  const reply = {
    id: "orchestrator-reply",
    role: "assistant",
    content: "I'll calculate the monthly payment and show the formula.",
  } satisfies Message;
  const result = {
    id: taskReportMessageId("result", "task-loan", "once-loan"),
    role: "assistant",
    content: "The monthly payment is $489.15.",
  } satisfies Message;
  const view = mounting(async () => stored([initial]), [initial]);
  await view.findByText(initial.content);
  // The turn's reply streams, and its end is held back until the test lets it go.
  let finish: () => void = () => {
    throw new Error("The run never started");
  };
  const ended = new Promise<void>((resolve) => {
    finish = resolve;
  });
  runStream = (input) => {
    const line = (event: unknown) =>
      new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
    return new NativeResponse(
      new ReadableStream({
        async start(controller) {
          for (const event of [
            {
              type: "RUN_STARTED",
              threadId: input.threadId,
              runId: input.runId,
            },
            {
              type: "TEXT_MESSAGE_START",
              messageId: reply.id,
              role: "assistant",
            },
            {
              type: "TEXT_MESSAGE_CONTENT",
              messageId: reply.id,
              delta: reply.content,
            },
            { type: "TEXT_MESSAGE_END", messageId: reply.id },
          ])
            controller.enqueue(line(event));
          await ended;
          // The endpoint ends its run with the thread as it was sent to it (ag-ui-langgraph does).
          controller.enqueue(
            line({
              type: "MESSAGES_SNAPSHOT",
              messages: [...input.messages, reply],
            }),
          );
          controller.enqueue(
            line({
              type: "RUN_FINISHED",
              threadId: input.threadId,
              runId: input.runId,
            }),
          );
          controller.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  };

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Work out the monthly payment on a $25,000 loan.",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(reply.content);
  const sent = runRequests[0]?.input.messages.at(-1);
  if (sent?.role !== "user") throw new Error("Missing the person's message");

  // The task's result is in the stored thread after the turn's reply, and the roster hears of it.
  history = async () => stored([initial, sent, reply, result]);
  await announce(30, channel, { text: result.content });
  // Long enough for the read the announcement asks for to have been made and merged.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  // Then the last of the turn reaches this tab, and the tab reports the turn's reply as it ends.
  await act(async () => {
    finish();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  await waitFor(() => expect(currentAgent().isRunning).toBe(false));
  // Every retry of the read the announcement started has had its time.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 2500));
  });

  expect(view.queryByText(result.content)).not.toBeNull();
  expect(currentAgent().messages.map((message) => message.id)).toEqual([
    initial.id,
    sent.id,
    reply.id,
    result.id,
  ]);
}, 10000);

/*
 * The same, with the store a beat behind: the roster tells of the task's result while this tab's
 * own turn is still ending, and the first read once the turn is over doesn't hold it yet. The read
 * the turn's end makes must wait for the line it was held back for, as any read for a Bot's line
 * does, not read once and stop: that left the result, and the card of what the task made, off the
 * screen until the chat was opened again (FOUND IN THE END-TO-END RUN on staging, 1.5 candidate 258).
 */
test("a task's result said while this tab's own turn is ending comes in once the turn is over, though the store is a beat behind", async () => {
  const reply = {
    id: "orchestrator-reply",
    role: "assistant",
    content: "I've started a task to write it.",
  } satisfies Message;
  const result = {
    id: taskReportMessageId("result", "task-note", "once-note"),
    role: "assistant",
    content: "The launch note is ready.",
  } satisfies Message;
  const view = mounting(async () => stored([initial]), [initial]);
  await view.findByText(initial.content);
  let finish: () => void = () => {
    throw new Error("The run never started");
  };
  const ended = new Promise<void>((resolve) => {
    finish = resolve;
  });
  runStream = (input) => {
    const line = (event: unknown) =>
      new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
    return new NativeResponse(
      new ReadableStream({
        async start(controller) {
          for (const event of [
            {
              type: "RUN_STARTED",
              threadId: input.threadId,
              runId: input.runId,
            },
            {
              type: "TEXT_MESSAGE_START",
              messageId: reply.id,
              role: "assistant",
            },
            {
              type: "TEXT_MESSAGE_CONTENT",
              messageId: reply.id,
              delta: reply.content,
            },
            { type: "TEXT_MESSAGE_END", messageId: reply.id },
          ])
            controller.enqueue(line(event));
          await ended;
          controller.enqueue(
            line({
              type: "MESSAGES_SNAPSHOT",
              messages: [...input.messages, reply],
            }),
          );
          controller.enqueue(
            line({
              type: "RUN_FINISHED",
              threadId: input.threadId,
              runId: input.runId,
            }),
          );
          controller.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  };

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Write the launch note.",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(reply.content);
  const sent = runRequests[0]?.input.messages.at(-1);
  if (sent?.role !== "user") throw new Error("Missing the person's message");

  // The store holds the result only from its second read after the turn is over.
  let turnOver = false;
  let readsAfterTurn = 0;
  history = async () => {
    if (turnOver) readsAfterTurn += 1;
    return stored(
      turnOver && readsAfterTurn > 1
        ? [initial, sent, reply, result]
        : [initial, sent, reply],
    );
  };
  await announce(30, channel, { text: result.content });
  // Long enough for the read the announcement asks for to have been held back for the turn.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  await act(async () => {
    turnOver = true;
    finish();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  await waitFor(() => expect(currentAgent().isRunning).toBe(false));

  await waitFor(() => expect(view.queryByText(result.content)).not.toBeNull(), {
    timeout: 5000,
  });
  expect(readsAfterTurn).toBeGreaterThanOrEqual(2);
  expect(currentAgent().messages.map((message) => message.id)).toEqual([
    initial.id,
    sent.id,
    reply.id,
    result.id,
  ]);
}, 10000);

test("a ready durable mount adds the newer turn beyond the gateway snapshot", async () => {
  const view = mounting(async () => stored([initial, fresh]), [initial]);
  await view.findByText(fresh.content);
  expect(view.getByText(initial.content)).toBeTruthy();
  expect(view.queryByText(unavailable)).toBeNull();
  expect(currentAgent().messages.map((message) => message.id)).toEqual([
    "initial",
    "fresh",
  ]);
});

test.each([false, true])(
  "mount keeps a readable gateway tool result while restoring newer durable replies (longer store: %s)",
  async (longerStore) => {
    const toolCall = {
      id: "tool-call",
      role: "assistant",
      toolCalls: [
        {
          id: "call",
          type: "function",
          function: { name: "inspect", arguments: "{}" },
        },
      ],
    } satisfies Message;
    const toolResult = {
      id: "tool-result",
      role: "tool",
      toolCallId: "call",
      content: "Readable gateway tool output",
    } satisfies Message;
    const latest = {
      id: "latest",
      role: "assistant",
      content: "Latest durable reply",
    } satisfies Message;
    const later = longerStore ? [fresh, latest] : [fresh];
    const snapshot = [initial, toolCall, toolResult];
    const view = mounting(
      async () =>
        stored([
          initial,
          toolCall,
          { ...toolResult, content: { unsupported: "stored result shape" } },
          ...later,
        ]),
      snapshot,
    );
    await view.findByText(fresh.content);
    if (longerStore) expect(view.getByText(latest.content)).toBeTruthy();
    expect(view.getByText(oneHole)).toBeTruthy();
    expect(currentAgent().messages).toEqual([...snapshot, ...later]);
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.type(
      view.getByRole("textbox", { name: "Message" }),
      "Continue restored conversation",
    );
    await user.click(view.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(runRequests).toHaveLength(1));
    expect(runRequests[0]?.input.threadId).toBe(channel.threadId);
    expect(runRequests[0]?.input.messages.slice(0, -1)).toEqual([
      ...snapshot,
      ...later,
    ]);
  },
);

/*
 * A STALL RELEASES THE SEND GATE AT ONCE, AND IS WAITED FOR RATHER THAN ASKED AGAIN. The read on
 * opening stops holding the message after its deadline, and the message goes then, as it always
 * has. The read itself goes on. A read that was only slow (a link busy with a 95MB picture, a long
 * conversation the store takes seconds to build) used to be cut off there and asked again, four
 * times more, each cut off the same way: a long conversation opened empty and said "Couldn't load
 * earlier messages", and the store built its history once for every ask. Now the one read is waited
 * for, and what it brings is merged when it lands.
 */
test("a stalled mount history read releases the send gate at once, and is waited for rather than asked again", async () => {
  const pending = delayedResponse();
  // Each request its own answer, as a server gives: one body can be read only once.
  const view = mounting(
    (_threadId) => pending.promise.then((response) => response.clone()),
    [initial],
  );
  await waitFor(() => expect(historyReads).toHaveLength(1));
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Send while history stalls",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));

  // Released by the first read's deadline, as before, and no notice: the read is still on its way.
  await waitFor(() => expect(runRequests).toHaveLength(1), { timeout: 4000 });
  expect(view.queryByText(unavailable)).toBeNull();
  expect(runRequests[0]?.path).toBe("/api/copilotkit/agent/refresh-bot/run");
  expect(runRequests[0]?.input.threadId).toBe(channel.threadId);
  expect(runRequests[0]?.input.messages.slice(0, -1)).toEqual([initial]);
  expect(runRequests[0]?.input.messages.at(-1)).toMatchObject({
    role: "user",
    content: "Send while history stalls",
  });

  /*
   * Past every retry a read cut off at its deadline used to make. Two reads: the opening's, still
   * on its way, and one once the turn sent meanwhile was over, for what that turn stored. None
   * asked again because a read was slow.
   */
  await act(() => new Promise((resolve) => setTimeout(resolve, 5000)));
  expect(historyReads).toHaveLength(2);
  expect(view.queryByText(unavailable)).toBeNull();

  // The store answers at last, with the history and the message sent meanwhile: it is merged.
  const sent = runRequests[0]?.input.messages.at(-1);
  if (sent?.role !== "user") throw new Error("Missing UI user message");
  await act(async () => pending.resolve(stored([initial, fresh, sent])));
  await view.findByText(fresh.content);
  expect(view.queryByText(unavailable)).toBeNull();
  const transcript = view.container.textContent ?? "";
  expect(transcript.indexOf(fresh.content)).toBeLessThan(
    transcript.indexOf("Send while history stalls"),
  );
}, 20_000);

test("a mount history read that succeeds on a retry shows its messages and no notice", async () => {
  let reads = 0;
  const view = mounting(async () => {
    reads += 1;
    return reads === 1
      ? new NativeResponse("failed", { status: 500 })
      : stored([initial, fresh]);
  });

  await view.findByText(fresh.content, {}, { timeout: 6000 });
  expect(view.queryByText(unavailable)).toBeNull();
  expect(historyReads.length).toBeGreaterThanOrEqual(2);
}, 10_000);

test("a UI send waits for mount history before adding its message", async () => {
  const pending = delayedResponse();
  const view = mounting(() => pending.promise, [initial]);
  await waitFor(() => expect(historyReads).toHaveLength(1));
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Send after restore",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  expect(runRequests).toHaveLength(0);
  expect(currentAgent().messages).toEqual([initial]);
  await act(async () => pending.resolve(stored([initial, fresh])));
  await waitFor(() => expect(runRequests).toHaveLength(1));
  expect(runRequests[0]?.input.messages.slice(0, -1)).toEqual([initial, fresh]);
  expect(runRequests[0]?.input.messages.at(-1)).toMatchObject({
    role: "user",
    content: "Send after restore",
  });
});

test("an unmounted history read cannot append messages to its former agent", async () => {
  const pending = delayedResponse();
  const view = mounting(() => pending.promise, [initial]);
  await waitFor(() => expect(historyReads).toHaveLength(1));
  const formerAgent = currentAgent();
  view.unmount();
  await act(async () => pending.resolve(stored([initial, fresh])));
  expect(formerAgent.messages).toEqual([initial]);
});

test("explicit valid-empty durable history finishes without a failure notice", async () => {
  const view = mounting(async () => stored([]));
  await waitFor(() => expect(historyReads).toHaveLength(1));
  await waitFor(() =>
    expect(
      view
        .getByRole("textbox", { name: "Message" })
        .getAttribute("contenteditable"),
    ).toBe("true"),
  );
  expect(view.queryByText(unavailable)).toBeNull();
  expect(currentAgent().messages).toEqual([]);
});

test("headless unreadable-only history updates the notice while preserving local messages", async () => {
  const view = await mounted();
  await act(async () => currentAgent().addMessage(local));
  history = async () => stored([broken]);
  await announce(1);
  await view.findByText(oneHole);
  expect(currentAgent().messages.map((message) => message.id)).toEqual([
    "initial",
    "local",
  ]);
});

test("a successful same-message refresh is not overwritten by later unavailable retries", async () => {
  const view = await mounted();
  await act(async () => currentAgent().addMessage(local));
  const beforeRefresh = historyReads.length;
  let refreshReads = 0;
  const lastRetry = delayedResponse();
  history = async () => {
    refreshReads += 1;
    if (refreshReads === 1) return stored([initial, broken]);
    if (refreshReads === 2)
      return new NativeResponse("failed", { status: 500 });
    return lastRetry.promise;
  };

  await announce(1);
  await view.findByText(oneHole);
  /*
   * The refresh retries at 0, 750 and 1500 ms after each read, so its last read lands about 2250 ms
   * after the first. This used to sleep 2300 ms and then count, a margin of about 45 ms: on a busy
   * runner the retry timers fire late, the sleep ended before the third read, and the count came out
   * 2. So it waits for the third read itself, then answers it here, inside act, so the failure that
   * read reports has been handled before the notice is checked.
   */
  await waitFor(() => expect(historyReads.length - beforeRefresh).toBe(3), {
    timeout: 4000,
  });
  await act(async () => {
    lastRetry.resolve(new NativeResponse("failed", { status: 500 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(historyReads.length - beforeRefresh).toBe(3);
  expect(view.getByText(oneHole)).toBeTruthy();
  expect(view.queryByText(unavailable)).toBeNull();
  expect(currentAgent().messages.map((message) => message.id)).toEqual([
    "initial",
    "local",
  ]);
}, 5000);

test("a cached Bot activity before mount retries stale durable history and restores the later message", async () => {
  const later = {
    id: "cached-activity-reply",
    role: "assistant",
    content: "Cached activity durable reply",
  } satisfies Message;
  let reads = 0;
  const view = mounting(
    async () => {
      reads += 1;
      return stored(reads < 3 ? [initial] : [initial, later]);
    },
    [initial],
    {
      agentId: "refresh-bot",
      at: "2026-09-10T12:00:00.000Z",
      text: "Cached Bot activity",
    },
  );

  await view.findByText(later.content, {}, { timeout: 3000 });

  expect(reads).toBe(3);
  expect(historyReads).toEqual([
    channel.threadId,
    channel.threadId,
    channel.threadId,
  ]);
  expect(currentAgent().messages.map((message) => message.id)).toEqual([
    "initial",
    later.id,
  ]);
  expect(view.queryByText(unavailable)).toBeNull();
});

test("a first ready stale refresh still retries and renders a later stored message", async () => {
  const view = await mounted();
  const beforeRefresh = historyReads.length;
  let refreshReads = 0;
  history = async () => {
    refreshReads += 1;
    return stored(refreshReads === 1 ? [initial] : [initial, fresh]);
  };

  await announce(1);
  await view.findByText(fresh.content);

  expect(historyReads.length - beforeRefresh).toBe(2);
  expect(view.queryByText(unavailable)).toBeNull();
  expect(currentAgent().messages.map((message) => message.id)).toEqual([
    "initial",
    "fresh",
  ]);
}, 3000);

/*
 * A BOT'S LINE ALREADY ON SCREEN IS READ FOR ONCE. The list announces every Bot reply, and the
 * conversation reads its history to bring the reply in. When the reply is already there (it streamed
 * in, or an earlier read brought it), the read brings nothing new, and that used to count as the store
 * being behind: the whole history was read twice more, 750 ms and 1.5 s later, for every reply. On a
 * long conversation that is the store building hundreds of messages three times over for nothing.
 */
test("a Bot's reply the list announces, already on screen, is read for once in a long conversation, not three times", async () => {
  const long: Message[] = Array.from({ length: 400 }, (_, turn) =>
    turn % 2 === 0
      ? { id: `asked-${turn}`, role: "user", content: `Question ${turn}` }
      : {
          id: `answered-${turn}`,
          role: "assistant",
          content: `Answer ${turn}: ${"the details of the answer ".repeat(20)}`,
        },
  );
  const newest = long.at(-1) as Message & { content: string };
  const view = mounting(async () => stored(long), long);
  await view.findByText(/Answer 399:/);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 2_500));
  });
  const before = historyReads.length;

  // The list announces the reply on screen, cut as the list cuts it: the conversation reads once,
  // and that read is the last.
  await announce(1, channel, { text: `${newest.content.slice(0, 199)}…` });
  await waitFor(() => expect(historyReads.length - before).toBe(1));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 2_500));
  });
  expect(historyReads.length - before).toBe(1);
  expect(currentAgent().messages).toHaveLength(400);
  expect(view.queryByText(unavailable)).toBeNull();
}, 10_000);

/*
 * A NOTICE IS NEVER WAITED FOR. The list's last line can be OpenBot saying how something went, which is
 * no message in the conversation. The app took the history to be running behind and read all of it
 * three more times, on every opening. The server says which lines are notices (`lastMessageIsNotice`).
 */
const NOTICES = [
  ["a routine that failed", "This routine failed: The service did not answer."],
  ["a routine that didn't run", "This routine didn't run on December 29."],
  [
    "a routine switched off",
    "This routine has failed ten times in a row, so I have switched it off.",
  ],
  [
    "a step that was skipped",
    "Skipped a step that needs your approval: Send the summary.",
  ],
  ["work waiting for the person", "This action is waiting for your approval."],
  ["a question", "A question needs your answer: Which region?"],
  ["a goal that failed", "This goal failed: The service did not answer."],
  ["a run given up on", "OpenBot's own service stopped answering."],
] as const;

/** Longer than every wait the app makes for a store that is behind. */
const pastEveryRetry = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 2_600));
  });

test.each(NOTICES)(
  "opening a conversation that ends on %s reads its history once, and once more when it lands there",
  async (_, text) => {
    const view = mounting(async () => stored([initial]), [initial], {
      agentId: "refresh-bot",
      at: "2026-09-10T12:00:00.000Z",
      text,
      notice: true,
    });
    await view.findByText(initial.content);
    await pastEveryRetry();
    expect(historyReads).toHaveLength(1);

    await announce(1, channel, {
      at: "2026-09-10T12:00:01.000Z",
      text,
      notice: true,
    });
    await pastEveryRetry();
    expect(historyReads).toHaveLength(2);
    expect(view.queryByText(unavailable)).toBeNull();
  },
  10_000,
);

test("a reply still on its way is waited for when a notice lands right behind it", async () => {
  const view = await mounted();
  const before = historyReads.length;
  // The store is behind the list: the reply is in its third answer.
  history = async () =>
    stored(historyReads.length - before < 3 ? [initial] : [initial, fresh]);

  await announce(1, channel, { text: fresh.content });
  await announce(2, channel, {
    text: "Skipped a step that needs your approval: Send the summary.",
    notice: true,
  });

  await view.findByText(fresh.content, {}, { timeout: 4000 });
  expect(view.queryByText(unavailable)).toBeNull();
}, 8000);

test("a reply after a notice is waited for as any reply is", async () => {
  const view = mounting(async () => stored([initial]), [initial], {
    agentId: "refresh-bot",
    at: "2026-09-10T12:00:00.000Z",
    text: "This routine failed: The service did not answer.",
    notice: true,
  });
  await view.findByText(initial.content);
  await pastEveryRetry();
  const before = historyReads.length;
  history = async () =>
    stored(historyReads.length - before < 3 ? [initial] : [initial, fresh]);

  await announce(1, channel, {
    at: "2026-09-10T12:00:05.000Z",
    text: fresh.content,
  });

  await view.findByText(fresh.content, {}, { timeout: 4000 });
  expect(historyReads.length - before).toBe(3);
}, 10_000);

test("mixed history, exhausted failure, and recovery update the notice without duplicating messages", async () => {
  const view = await mounted();
  await act(async () => currentAgent().addMessage(local));
  history = async () => stored([initial, fresh, broken]);
  await announce(1);
  await view.findByText("Fresh stored reply");
  await view.findByText(oneHole);
  const beforeFailure = historyReads.length;
  history = async () => new NativeResponse("failed", { status: 500 });
  await announce(2);
  // What's new couldn't be read, tried again by itself first: said as that, not as history lost.
  await view.findByRole("button", { name: "Try again" }, { timeout: 12_000 });
  expect(historyReads.length - beforeFailure).toBe(
    1 + NEWS_RETRY_DELAYS_MS.length,
  );
  expect(view.queryByText(unavailable)).toBeNull();
  expect(view.getByText(oneHole)).toBeTruthy();
  history = async () => stored([initial, fresh]);
  await announce(3);
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Try again" })).toBeNull(),
  );
  await waitFor(() => expect(view.queryByText(oneHole)).toBeNull());
  expect(view.queryByText(unavailable)).toBeNull();
  expect(currentAgent().messages.map((message) => message.id)).toEqual([
    "initial",
    "local",
    "fresh",
  ]);
}, 20_000);

/*
 * A REPLY FROM ANOTHER TAB COMES IN EVEN WHEN THE STORE CAN'T GIVE IT AT FIRST. Found on a
 * 3,300-message conversation: a reply sent from another tab shows here only through the read of
 * what's new, the store was busy, the read failed, and the conversation said "Couldn't load earlier
 * messages" under a working history and never asked again, so the reply never showed. A read of
 * what's new is tried again by itself, waiting longer each time, as a query is and as Claude Code
 * retries a dropped request; only when every try fails is it said, in its own words, with Try again.
 */
test("a reply sent from another tab comes in by itself when the store fails the first reads of what's new", async () => {
  const view = await mounted();
  const before = historyReads.length;
  let reads = 0;
  history = async () => {
    reads += 1;
    return reads <= 3
      ? new NativeResponse("busy", { status: 503 })
      : stored([initial, fresh]);
  };
  await announce(1, channel, { text: fresh.content });
  await view.findByText(fresh.content, {}, { timeout: 12_000 });
  expect(historyReads.length - before).toBe(4);
  // Nothing said: the reads tried again by themselves did the job.
  expect(view.queryByText(unavailable)).toBeNull();
  expect(view.queryByRole("button", { name: "Try again" })).toBeNull();
}, 20_000);

test("a read of what's new that fails every try says so with Try again, and Try again brings the reply in", async () => {
  const view = await mounted();
  history = async () => new NativeResponse("busy", { status: 503 });
  await announce(1, channel, { text: fresh.content });
  const tryAgain = await view.findByRole(
    "button",
    { name: "Try again" },
    { timeout: 12_000 },
  );
  // Over the view, not in the column above the box, where it took room and moved the rows.
  expect(tryAgain.closest("[data-newer-messages]")).not.toBeNull();
  expect(tryAgain.closest("[data-slot=message-scroller]")).not.toBeNull();
  // The history on screen is all there: nothing says it isn't.
  expect(view.queryByText(unavailable)).toBeNull();
  expect(view.getByText(initial.content)).toBeTruthy();

  history = async () => stored([initial, fresh]);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(tryAgain);
  await view.findByText(fresh.content);
  expect(view.queryByRole("button", { name: "Try again" })).toBeNull();
}, 20_000);

test("a slower refresh cannot replace a newer notice or append obsolete history", async () => {
  const view = await mounted();
  const old = delayedResponse();
  history = () => old.promise;
  await announce(1);
  await waitFor(() => expect(historyReads).toHaveLength(2));
  history = async () => stored([initial, fresh, broken]);
  await announce(2);
  await view.findByText("Fresh stored reply");
  await act(async () =>
    old.resolve(
      stored([
        { id: "obsolete", role: "assistant", content: "Obsolete history" },
      ]),
    ),
  );
  expect(view.getByText(oneHole)).toBeTruthy();
  expect(view.queryByText("Obsolete history")).toBeNull();
});

test("a cancelled channel refresh cannot replace the next channel's notice or messages", async () => {
  const view = await mounted();
  const old = delayedResponse();
  history = () => old.promise;
  await announce(1);
  await waitFor(() => expect(historyReads).toHaveLength(2));
  const next = { ...channel, id: "next-channel", threadId: "next-thread" };
  history = async () => stored([initial, broken]);
  cacheChannel(next);
  view.rerender(tree(next));
  await view.findByText(oneHole);
  await act(async () =>
    old.resolve(
      stored([
        { id: "obsolete", role: "assistant", content: "Wrong channel history" },
      ]),
    ),
  );
  expect(view.getByText(oneHole)).toBeTruthy();
  expect(currentAgent(next).messages.map((message) => message.id)).toEqual([
    "initial",
  ]);
  expect(view.queryByText("Wrong channel history")).toBeNull();
});

test.each(["unavailable", "unreadable", "readable"])(
  "a delayed %s mount read cannot overwrite the notice from a newer Bot refresh",
  async (outcome) => {
    const old = delayedResponse();
    const view = mounting(() => old.promise);
    await waitFor(() => expect(historyReads).toHaveLength(1));
    history = async () => stored([fresh, broken]);
    /*
     * Once the opening is over, its read still out: what's heard before then is the opening's to
     * bring in (see the reload test below), and asked for meanwhile it was a second copy of it.
     */
    await act(() => new Promise((resolve) => setTimeout(resolve, 3_500)));
    await announce(1);
    await waitFor(() =>
      expect(currentAgent().messages.map((message) => message.id)).toEqual([
        "fresh",
      ]),
    );
    await act(async () =>
      old.resolve(
        outcome === "unavailable"
          ? new NativeResponse("failed", { status: 500 })
          : outcome === "unreadable"
            ? stored([broken, { ...broken, id: "old-hole" }])
            : stored([
                fresh,
                { id: "obsolete", role: "assistant", content: "Old reply" },
              ]),
      ),
    );
    await view.findByText(oneHole);
    expect(currentAgent().messages.map((message) => message.id)).toEqual([
      "fresh",
    ]);
  },
  15_000,
);

test.each([false, true])(
  "recovery restores durable order after a UI send (known prefix: %s)",
  async (prefixPresent) => {
    const view = mounting(async () =>
      prefixPresent
        ? stored([initial])
        : new NativeResponse("failed", { status: 500 }),
    );
    // A failed read on opening is said once its retries have failed too.
    await view.findByText(
      prefixPresent ? initial.content : unavailable,
      {},
      { timeout: 6000 },
    );
    const user = userEvent.setup({ document: view.container.ownerDocument });
    const editor = view.getByRole("textbox", { name: "Message" });
    await user.type(editor, "Local turn after mount completed");
    await user.click(view.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(runRequests).toHaveLength(1));
    const sent = runRequests[0]?.input.messages.at(-1);
    if (sent?.role !== "user") throw new Error("Missing UI user message");
    history = async () => stored([initial, sent, fresh]);
    await announce(1);
    await view.findByText(fresh.content);
    expect(view.queryByText(unavailable)).toBeNull();
    const transcript = view.container.textContent ?? "";
    expect(transcript.indexOf(initial.content)).toBeLessThan(
      transcript.indexOf("Local turn after mount completed"),
    );
    expect(transcript.indexOf("Local turn after mount completed")).toBeLessThan(
      transcript.indexOf(fresh.content),
    );
    await user.type(editor, "Capture restored ordering");
    await user.click(view.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(runRequests).toHaveLength(2));
    expect(runRequests[1]?.input.threadId).toBe(channel.threadId);
    expect(runRequests[1]?.input.messages.slice(0, 3)).toEqual([
      initial,
      sent,
      fresh,
    ]);
    expect(currentAgent().messages.map((message) => message.id)).toEqual(
      runRequests[1]?.input.messages.map((message) => message.id),
    );
  },
);

test.each(["mount", "refresh"])(
  "%s restores a shorter durable snapshot around local messages without replacing their content",
  async (phase) => {
    const toolCall = {
      id: "tool-call",
      role: "assistant",
      toolCalls: [
        {
          id: "call",
          type: "function",
          function: { name: "inspect", arguments: "{}" },
        },
      ],
    } satisfies Message;
    const toolResult = {
      id: "tool-result",
      role: "tool",
      toolCallId: "call",
      content: "Local tool output",
    } satisfies Message;
    const streaming = {
      id: "streaming",
      role: "assistant",
      content: "Current streamed text",
    } satisfies Message;
    const secondAnchor = {
      id: "second-anchor",
      role: "user",
      content: "Current anchor content",
    } satisfies Message;
    const prefix = {
      id: "prefix",
      role: "assistant",
      content: "Missing durable prefix",
    } satisfies Message;
    const interior = {
      id: "interior",
      role: "assistant",
      content: "Missing durable interior",
    } satisfies Message;
    const snapshot = [
      local,
      initial,
      toolCall,
      toolResult,
      secondAnchor,
      streaming,
    ];
    const durable = [
      prefix,
      // A store behind holds an older version of the reply: its start. It never cuts the reply short.
      { ...initial, content: "Stored open" },
      interior,
      { ...secondAnchor, content: "Stale anchor content" },
      fresh,
    ];
    const view = mounting(
      async () => stored(phase === "mount" ? durable : []),
      snapshot,
    );
    if (phase === "refresh") {
      await view.findByText(streaming.content);
      history = async () => stored(durable);
      await announce(1);
    }
    await view.findByText(interior.content);
    expect(currentAgent().messages).toEqual([
      local,
      prefix,
      initial,
      toolCall,
      toolResult,
      interior,
      secondAnchor,
      streaming,
      fresh,
    ]);
    history = async () =>
      stored([prefix, initial, interior, secondAnchor, interior]);
    await announce(2);
    await waitFor(() => expect(historyReads.length).toBeGreaterThanOrEqual(3));
    expect(currentAgent().messages).toEqual([
      local,
      prefix,
      initial,
      toolCall,
      toolResult,
      interior,
      secondAnchor,
      streaming,
      fresh,
    ]);
  },
);

test.each(["mount", "refresh"])(
  "%s without shared IDs keeps local order and appends unique durable messages",
  async (phase) => {
    const view = mounting(
      async () => stored(phase === "mount" ? [fresh, fresh] : []),
      [initial, local],
    );
    if (phase === "refresh") {
      await view.findByText(initial.content);
      history = async () => stored([fresh, fresh]);
      await announce(1);
    }
    await view.findByText(fresh.content);
    expect(currentAgent().messages).toEqual([initial, local, fresh]);
  },
);

/** Whether a click on `element` is held back, as the transcript's read-only rows hold it. */
function pressHeld(element: Element): boolean {
  const click = new MouseEvent("click", { bubbles: true, cancelable: true });
  element.dispatchEvent(click);
  return click.defaultPrevented;
}

/**
 * Going back to a conversation shows it at once. It used to be drawn from nothing each time: an empty
 * transcript while the join and the history read ran one after the other, then every message sliding
 * in again. What it showed the last time stays on screen while that happens, and the history read,
 * which still runs, brings in what is new.
 */
test("a conversation opened again shows what it showed last time before its history answers", async () => {
  const first = await mounted();
  first.unmount();

  let answer: (response: Response) => void = () => {};
  const view = mounting(
    () =>
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
  );

  // The history read has not answered: this is what was kept.
  const kept = await view.findByText("Stored opening");
  // Seen, not used: a press on it would act on a conversation the agent has not restored yet.
  expect(pressHeld(kept)).toBe(true);
  // Already the conversation on screen, so it does not slide in as a conversation opened afresh does.
  expect(kept.closest(".history-arrive")).toBeNull();

  await act(async () => answer(stored([initial, fresh])));
  expect(await view.findByText("Fresh stored reply")).toBeTruthy();
  expect(pressHeld(view.getByText("Stored opening"))).toBe(false);
});

test("a conversation never opened shows nothing of its history before the history answers", async () => {
  let answer: (response: Response) => void = () => {};
  const view = mounting(
    () =>
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
  );
  await waitFor(() => expect(historyReads).toEqual([channel.threadId]));

  expect(view.queryByText("Stored opening")).toBeNull();

  await act(async () => answer(stored([initial])));
  const opened = await view.findByText("Stored opening");
  // Opened afresh, its history slides in (the contrast to the test above).
  expect(opened.closest(".history-arrive")).not.toBeNull();
});

/*
 * A RELOAD OF A LONG CONVERSATION READS ITS HISTORY ONCE, AND SHOWS IT LOADING UNTIL IT IS IN. Found
 * on a 3,300-message conversation whose store took seconds to answer: the conversation list loaded a
 * moment after the conversation opened, its Bot's last line was taken for news, and a second read of
 * the same newest page went out beside the opening's. That read also took the history over from the
 * opening, which then dropped its loading state with nothing to show: an empty conversation for
 * seconds, then the history. The list's line is the opening's to bring in, as it is when the list is
 * there first.
 */
test("a reload whose conversation list loads after it opens reads the history once, and shows it loading until it is in", async () => {
  const view = mounting(
    () =>
      new Promise<Response>((resolve) =>
        setTimeout(() => resolve(stored([initial, fresh])), 4_000),
      ),
    [],
    null,
    false,
    false,
  );
  // The list lands a moment later, with the Bot's last line, as the sidebar's read does.
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  await act(async () =>
    cacheChannel(channel, {
      text: fresh.content,
      at: "2026-09-09T00:00:00.000Z",
    }),
  );
  // Every moment until the history is in, the conversation says it is loading: never empty.
  const loading = () =>
    view.queryByRole("status", { name: "Loading this conversation" });
  for (let waited = 0; !view.queryByText(fresh.content); waited += 100) {
    if (waited > 8_000) throw new Error("the history never came in");
    expect(loading()).not.toBeNull();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  }
  expect(loading()).toBeNull();
  // One read of the history, and none after it for the list's line it already holds.
  await act(() => new Promise((resolve) => setTimeout(resolve, 2_500)));
  expect(historyReads).toEqual([channel.threadId]);
}, 20_000);

/**
 * A conversation opened again reads only what is new: it asks after the message before its newest
 * turn, and shows what it kept up to there with what the server sent after it.
 */
test("a conversation opened again asks only for what is new, and shows it after what it kept", async () => {
  const first = mounting(async () => stored([initial, local]));
  await first.findByText("Local message stays");
  first.unmount();

  const view = mounting(async () =>
    NativeResponse.json({
      messages: [local, fresh],
      after: { messageId: initial.id, found: true },
    }),
  );

  expect(await view.findByText("Fresh stored reply")).toBeTruthy();
  expect(historyAsked[0]?.searchParams.get("after")).toBe(initial.id);
  // What was kept up to the anchor is still there, once.
  expect(view.getAllByText("Stored opening")).toHaveLength(1);
  expect(view.getAllByText("Local message stays")).toHaveLength(1);
});

/*
 * THE CONVERSATION OPEN AT SIGN-OUT IS NOT KEPT EITHER. Signing out lets every kept conversation go
 * (`signOutMutationOptions`), and only then goes to the sign-in screen, which is what closes the
 * conversation on screen. It was kept as it closed, after the store had been emptied, so the next
 * person in this page found it drawn on opening it. Switching organization goes the same way: the
 * store is emptied as the organization changes, and the conversation closes after.
 */
test("a conversation open while everything kept is let go is not kept as it closes", async () => {
  const first = await mounted();
  // As signing out, or a change of organization, does while the conversation is still on screen.
  forgetTranscripts();
  first.unmount();

  let answer: (response: Response) => void = () => {};
  const view = mounting(
    () =>
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
  );
  await waitFor(() => expect(historyReads).toEqual([channel.threadId]));

  expect(view.queryByText("Stored opening")).toBeNull();

  await act(async () => answer(stored([initial])));
  expect(await view.findByText("Stored opening")).toBeTruthy();
});

/*
 * THE NOTICE OF AN UNREADABLE MESSAGE STAYS ON REOPEN. A read after the anchor counts only what
 * follows it, and the kept copy holds only the readable messages, so a message before the anchor that
 * could not be read went uncounted and the notice under the history went with it. A conversation
 * kept with any unreadable message reads its whole history again, which counts them.
 */
test("a conversation with an unreadable message still says so when it is opened again", async () => {
  forgetTranscripts();
  const whole = async () => stored([initial, broken, local]);
  const first = mounting(whole);
  await first.findByText(oneHole);
  first.unmount();

  const view = mounting(async () =>
    historyAsked.at(-1)?.searchParams.has("after")
      ? NativeResponse.json({
          messages: [local, fresh],
          after: { messageId: initial.id, found: true },
        })
      : stored([initial, broken, local, fresh]),
  );

  expect(await view.findByText("Fresh stored reply")).toBeTruthy();
  expect(await view.findByText(oneHole)).toBeTruthy();
  expect(historyAsked[0]?.searchParams.has("after")).toBe(false);
});

/*
 * A CONVERSATION THAT HEARD NOTHING CATCHES UP BY ITSELF. Found in dogfooding (14 Dec 2026): a Chief
 * of Staff conversation left open since Friday still showed Friday's morning brief on Monday. The
 * socket that announces news had gone quiet without closing, so the list never announced Monday's
 * brief and the conversation never read it; the header above, read on its own, was current. Here the
 * list says nothing at all (no `announce`): only the conversation's own read knows it was spoken in
 * since. Seen again, or back online, the conversation asks that read, and reads what's new.
 */
test.each([
  [
    "seen again",
    () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    },
  ],
  [
    "back online",
    () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    },
  ],
])(
  "a conversation whose news the socket never brought shows it once the page is %s",
  async (_moment, comeBack) => {
    const view = await mounted();
    await waitFor(() => expect(conversationReads).toBeGreaterThan(0));
    const before = historyReads.length;

    // Said while the page heard nothing: the store and the conversation's own read have it.
    history = async () => stored([initial, fresh]);
    saidAt = "2026-09-14T15:27:08.000Z";
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(view.queryByText("Fresh stored reply")).toBeNull();

    await act(async () => comeBack());
    expect(
      await view.findByText("Fresh stored reply", {}, { timeout: 5_000 }),
    ).toBeTruthy();
    expect(historyReads.length - before).toBe(1);
    expect(currentAgent().messages.map((message) => message.id)).toEqual([
      "initial",
      "fresh",
    ]);
  },
  10_000,
);

test("a conversation seen again with nothing said since reads its history no more", async () => {
  await mounted();
  await waitFor(() => expect(conversationReads).toBeGreaterThan(0));
  const reads = conversationReads;
  const before = historyReads.length;
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await waitFor(() => expect(conversationReads).toBe(reads + 1));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  expect(historyReads.length).toBe(before);
});
