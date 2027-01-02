import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import { type AgentProfile, agentQueryOptions } from "@/lib/agents/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { botSetupRoutes } from "./bot-setup-route";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";

/**
 * A run the Bot's own agent refused with 401 or 403 ends with a way to the Bot's key, under the
 * turn, for whoever manages the Bot, live and after a reload.
 *
 * Found dogfooding OpenBot Cloud after a move: every message to a Bot connected over AG-UI ended
 * "Research refused the request (error 401). Check that the key it was set up with is still
 * valid.", and nothing on screen led anywhere a key could be given. The server now ends such a run
 * with a RUN_ERROR coded `BOT_KEY_REFUSED` (api/openapi.yaml, Bot.hasAuth), and the conversation
 * keeps that code with the failure.
 *
 * The runtime is played at the HTTP boundary as it behaves (channel-failed-run-restore.test.tsx has
 * the long account): `/run` streams a run and records its events, and `/connect` replays them, which
 * is how a reload learns how the last run ended. Everything above that is the real provider, the
 * real ChannelChat and transcript, inside a router whose Setup page is the real Setup sections.
 */

type ChannelCache = InfiniteData<ChannelPage>;
const NativeResponse = globalThis.Response;
const ORIGIN = "http://openbot.invalid";
const BOT_ID = "research";
const channel: AgentChannel = {
  id: "key-channel",
  name: "Research",
  agentIds: [BOT_ID],
  threadId: "key-thread",
  active: true,
  lastMessageAt: "2026-11-30T00:00:00.000Z",
};
/** What the server says when the Bot's agent refuses its key, as it ends the run. */
const REFUSED =
  "Research refused the request (error 401). Check that the key it was set up with is still valid.";

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  id: BOT_ID,
  name: "Research",
  title: "Research",
  roleDescription: "Finds things out.",
  avatarSeed: BOT_ID,
  visibility: "private",
  endpoint: "https://research-agent.up.railway.app/ag-ui",
  builtIn: false,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
};

/**
 * How the next `/run` ends: the RUN_ERROR it streams, with or without a code. `thenFails` is the
 * runtime's client failing the run after it as well, in the same words, as the client OpenBot runs
 * through does (the run's stream errors once the RUN_ERROR is through).
 */
let plans: {
  message: string;
  code?: string;
  thenFails?: boolean;
  metadata?: Record<string, unknown>;
}[] = [];
let bot: AgentProfile = BOT;
let recorded = new Map<string, unknown[]>();
let stored = new Map<string, Message[]>();
let originalFetch: typeof fetch;

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function run(input: RunAgentInput): Response {
  const plan = plans.shift();
  if (!plan) throw new Error("A run nobody planned for");
  stored.set(input.threadId, [
    ...(stored.get(input.threadId) ?? []),
    ...input.messages.filter((message) => message.role === "user"),
  ]);
  const events = [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    {
      type: "RUN_ERROR",
      message: plan.message,
      ...(plan.code ? { code: plan.code } : {}),
      ...(plan.metadata ? { metadata: plan.metadata } : {}),
    },
  ];
  recorded.set(input.threadId, [
    ...(recorded.get(input.threadId) ?? []),
    ...events,
  ]);
  if (!plan.thenFails) return sse(events);
  const frames = events
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join("");
  return new NativeResponse(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frames));
        // Once the RUN_ERROR is through, the run itself fails, in the same words.
        setTimeout(() => controller.error(new Error(plan.message)), 20);
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

beforeAll(() => {
  GlobalRegistrator.register({ url: `${ORIGIN}/` });
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        ORIGIN,
      );
      const request = () =>
        input instanceof Request ? input : new Request(url, init);
      const bots = answerBotsList(url, init, { visible: [bot] });
      if (bots) return bots;
      if (url.pathname === botPath(BOT_ID)) return NativeResponse.json({ bot });
      if (url.pathname === botGrantsPath(BOT_ID)) return botGrantsResponse();
      if (url.pathname === botComponentsPath(BOT_ID))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect")) {
        const body = (await request().json()) as { threadId?: string };
        return sse(recorded.get(body.threadId ?? "") ?? []);
      }
      if (url.pathname.endsWith("/run"))
        return run(RunAgentInputSchema.parse(await request().json()));
      if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (/\/conversations\/[^/]+\/voice-sessions$/.test(url.pathname))
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/conversations\/[^/]+\/refused-turns$/.test(url.pathname))
        return NativeResponse.json({ refusedTurns: [], nextCursor: null });
      const thread = url.pathname.match(/\/threads\/([^/]+)\/messages$/);
      if (thread)
        return NativeResponse.json({
          messages: stored.get(decodeURIComponent(thread[1] ?? "")) ?? [],
        });
      // What else the screens ask (the Setup page's other rows) is not this test's business.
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
afterEach(() => {
  cleanup();
  queryClient.clear();
  plans = [];
  bot = BOT;
  recorded = new Map();
  stored = new Map();
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const rootRoute = createRootRoute();
const conversationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => (
    <ChannelChat channel={channel} key={channel.id} runtimeAgentId={BOT_ID} />
  ),
});
// The Bot's Setup and the screens under it, its key's among them.
const setupRoutes = botSetupRoutes(rootRoute);

/** A page load: a fresh provider and router, so nothing carries over but the server. */
function open() {
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: "2026-11-30T00:00:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: rootRoute.addChildren([conversationRoute, ...setupRoutes]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl={`${ORIGIN}/api/copilotkit`}>
        <RouterProvider router={router as never} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

async function send(view: ReturnType<typeof open>, text: string) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, text);
  await user.click(view.getByRole("button", { name: "Send message" }));
}

/** The way to the key under the stopped turn, once the Bot has been read. */
async function wayToKey(view: ReturnType<typeof open>) {
  const stopped = await view.findByTestId("transcript-stopped");
  expect(within(stopped).getByRole("alert").textContent).toBe(REFUSED);
  return view.findByRole("link", { name: "Add a key" });
}

test("a run the Bot's agent refused links to the Bot's key, live and after a reload, and the link opens the key's screen", async () => {
  plans = [{ message: REFUSED, code: "BOT_KEY_REFUSED" }];
  const live = open();
  await send(live, "Summarise my inbox");
  const link = await wayToKey(live);
  expect(link.getAttribute("href")).toBe(`/bots/${BOT_ID}/setup/key`);
  // Drawn as the stopped connection's ways on are: an outlined small button.
  expect(link.className).toContain("border-border");
  expect(link.className).toContain("h-7");

  live.unmount();
  queryClient.clear();
  const back = open();
  await back.findByText("Summarise my inbox");
  const again = await wayToKey(back);
  expect(again.getAttribute("href")).toBe(`/bots/${BOT_ID}/setup/key`);

  await act(async () => {
    fireEvent.click(again);
  });
  expect(await back.findByRole("heading", { name: "Add key" })).toBeTruthy();
  expect(((await back.findByLabelText("Key")) as HTMLInputElement).type).toBe(
    "password",
  );
});

/*
 * Found in the real product: the server's RUN_ERROR, code and all, reached the browser, and then
 * the runtime's client failed the run too, in the same words. That second failure was said over the
 * first without its code, and the turn ended with the sentence and no way to the key.
 */
test("the way to the key stays when the run fails again after its RUN_ERROR, and the failure is said once", async () => {
  plans = [{ message: REFUSED, code: "BOT_KEY_REFUSED", thenFails: true }];
  const view = open();
  await send(view, "Summarise my inbox");
  const link = await wayToKey(view);
  expect(link.getAttribute("href")).toBe(`/bots/${BOT_ID}/setup/key`);
  // Given the run's own failure time to land, the link is still there, under one sentence.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
  expect(view.getByRole("link", { name: "Add a key" })).toBeTruthy();
  expect(view.getAllByTestId("transcript-stopped")).toHaveLength(1);
  expect(view.getAllByText(REFUSED)).toHaveLength(1);
});

test("a Bot that has a key is offered to replace it", async () => {
  bot = { ...BOT, hasAuth: true };
  plans = [{ message: REFUSED, code: "BOT_KEY_REFUSED" }];
  const view = open();
  await send(view, "Summarise my inbox");
  await view.findByTestId("transcript-stopped");
  expect(
    (await view.findByRole("link", { name: "Replace the key" })).getAttribute(
      "href",
    ),
  ).toBe(`/bots/${BOT_ID}/setup/key`);
});

test("a run that failed some other way, or a Bot the person can't manage, gets no way to a key", async () => {
  plans = [{ message: "invalid x-api-key", code: "agent_error" }];
  const other = open();
  await send(other, "Summarise my inbox");
  await other.findByTestId("transcript-stopped");
  // Given the Bot's read time to land, nothing about a key is drawn.
  await waitFor(() =>
    expect(
      queryClient.getQueryData(["agents", "list", { hidden: false }]),
    ).toBeDefined(),
  );
  expect(other.queryByRole("link", { name: /key/ })).toBeNull();
  other.unmount();
  queryClient.clear();
  recorded = new Map();
  stored = new Map();

  bot = { ...BOT, canManage: false, mine: false, visibility: "public" };
  plans = [{ message: REFUSED, code: "BOT_KEY_REFUSED" }];
  const reader = open();
  await send(reader, "Summarise my inbox");
  const stopped = await reader.findByTestId("transcript-stopped");
  expect(within(stopped).getByRole("alert").textContent).toBe(REFUSED);
  await waitFor(() =>
    expect(
      queryClient.getQueryData(agentQueryOptions(BOT_ID).queryKey),
    ).toBeDefined(),
  );
  expect(reader.queryByRole("link", { name: /key/ })).toBeNull();
});

/*
 * A CONNECTED BOT THAT FAILED ON ITS OWN SIDE (P1, staging, 16 Dec 2026): the person read the Bot's
 * SDK error word for word ("Claude SDK cannot resume multiple pending tool calls. ..."). The server
 * now ends the run with OpenBot's sentence naming the Bot, and the Bot's own words beneath it in
 * `metadata.botSaid`. The sentence leads; the Bot's words
 * are kept behind a collapsed "Details", live and after a reload.
 */
test("a connected Bot's own failure says OpenBot's sentence, with the Bot's words collapsed under Details, live and after a reload", async () => {
  const sentence =
    "Research ran into a problem on its side and couldn't finish. Send your message again to try again.";
  const botSaid =
    "Claude SDK cannot resume multiple pending tool calls. The original pending batch is retained; SDK batch recovery is unsupported.";
  plans = [{ message: sentence, metadata: { botSaid } }];
  const expectDetails = async (view: ReturnType<typeof open>) => {
    const stopped = await view.findByTestId("transcript-stopped");
    // Beside Try again, the sentence's "send your message again" is the button's to say.
    within(stopped).getByRole("button", { name: "Try again" });
    expect(within(stopped).getByRole("alert").textContent).toBe(
      "Research ran into a problem on its side and couldn't finish.",
    );
    const details = within(stopped).getByTestId(
      "transcript-stopped-details",
    ) as HTMLDetailsElement;
    // Collapsed until asked for, and the Bot's words are in it, as it said them.
    expect(details.open).toBe(false);
    expect(within(details).getByText("Details")).toBeTruthy();
    expect(within(details).getByText(botSaid)).toBeTruthy();
  };
  const live = open();
  await send(live, "Save the notes and read them back");
  await expectDetails(live);

  live.unmount();
  queryClient.clear();
  const back = open();
  await back.findByText("Save the notes and read them back");
  await expectDetails(back);
});

test("a failure with no words of the Bot's draws no Details", async () => {
  plans = [{ message: "invalid x-api-key", code: "agent_error" }];
  const view = open();
  await send(view, "Summarise my inbox");
  const stopped = await view.findByTestId("transcript-stopped");
  expect(
    within(stopped).queryByTestId("transcript-stopped-details"),
  ).toBeNull();
});
