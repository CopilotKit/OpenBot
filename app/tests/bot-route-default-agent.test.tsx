import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { act } from "react";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { FAILURE_WORDS } from "@/lib/copilot/failure-words";
import {
  botAgent,
  drawBotPageWithoutProvider,
} from "./bot-route-default-agent.fixture";
import { botPath } from "./bots-api";

await drawBotPageWithoutProvider();
// After the stand-ins: a static import is hoisted and would load the route against the real modules.
const { Route: BotRoute } = await import("@/routes/_authed/_app/bot");

let originalRect: typeof HTMLElement.prototype.getBoundingClientRect;
beforeAll(() => {
  GlobalRegistrator.register();
  originalRect = HTMLElement.prototype.getBoundingClientRect;
});

const originalFetch = global.fetch;

afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
  HTMLElement.prototype.getBoundingClientRect = originalRect;
});

afterAll(() => GlobalRegistrator.unregister());

function agent(
  overrides: Partial<AgentProfile> & { id: string },
): AgentProfile {
  return {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    avatarSeed: "seed",
    builtIn: true,
    canManage: true,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    hidden: false,
    pinned: false,
    mine: true,
    name: "Agent",
    roleDescription: "Role",
    systemOwned: false,
    title: "Title",
    visibility: "private",
    ...overrides,
  };
}

function queryClientWithAgents(agents: AgentProfile[]) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: Number.POSITIVE_INFINITY,
      },
    },
  });
  queryClient.setQueryData(agentKeys.list(false), agents);
  return queryClient;
}

function queryClientWithAgentsAndFetchedAgent(
  agents: AgentProfile[],
  agentId: string,
  response: Response,
) {
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      // One Bot, read at the API's address (getBot), as the server answers it.
      if (url === botPath(agentId)) return response.clone();
      throw new Error(`Unexpected fetch: ${url}`);
    },
    { preconnect: originalFetch.preconnect },
  );
  return queryClientWithAgents(agents);
}

function queryClientWithFailingAgents() {
  global.fetch = Object.assign(
    async () => new Response(null, { status: 500 }),
    { preconnect: originalFetch.preconnect },
  );
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
}

const rootRoute = createRootRoute({ component: Outlet });
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  component: Outlet,
});
const appRoute = createRoute({
  id: "/_app",
  getParentRoute: () => authedRoute,
  component: Outlet,
});
type TestFileRouteWiring = Parameters<typeof BotRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
};

/*
 * TanStack's generated route tree wires file routes with update({ id, path, getParentRoute })
 * (app/src/routeTree.gen.ts), and the memory-router docs use an explicit test tree. The
 * createFileRoute update type exposed to tests does not include those generated wiring fields,
 * so this cast is confined to the file-route attachment point; the rendered component, router,
 * query data, and assertions stay typed.
 */
const testBotRoute = BotRoute.update({
  id: "/bot",
  path: "/bot",
  getParentRoute: () => appRoute,
} as TestFileRouteWiring);
const routeTree = rootRoute.addChildren([
  authedRoute.addChildren([appRoute.addChildren([testBotRoute])]),
]);

function renderBot(queryClient: QueryClient, initialEntry = "/bot") {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const GENERAL_ASSISTANT = agent({
  id: "general-assistant",
  name: "General Assistant",
  title: "Everyday work",
});

const PICKED_HARNESS = agent({
  builtIn: false,
  endpoint: "http://127.0.0.1:4201",
  id: "picked-harness",
  packageBotId: "picked-harness",
  name: "LangGraph",
  title: "LangGraph",
});

test("/bot defaults to the picked harness when this setup selected one", async () => {
  const view = renderBot(
    queryClientWithAgents([GENERAL_ASSISTANT, PICKED_HARNESS]),
  );

  expect(await view.findByRole("heading", { name: "LangGraph" })).toBeTruthy();
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe(
    "picked-harness",
  );
});

/*
 * A new organization has its own copies of the Bots OpenBot starts with, under generated ids. Each
 * still says which package Bot it is, so /bot opens the picked harness there too.
 */
test("/bot defaults to a new organization's copy of the picked harness", async () => {
  const view = renderBot(
    queryClientWithAgents([
      agent({
        id: "bot_4f1c2a",
        packageBotId: "general-assistant",
        name: "General Assistant",
        title: "Everyday work",
      }),
      agent({
        builtIn: false,
        endpoint: "http://127.0.0.1:4201",
        id: "bot_9c2e7d",
        packageBotId: "picked-harness",
        name: "LangGraph",
        title: "LangGraph",
      }),
    ]),
  );

  expect(await view.findByRole("heading", { name: "LangGraph" })).toBeTruthy();
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe("bot_9c2e7d");
});

test("/bot with an empty agent query uses the normal default Bot", async () => {
  const view = renderBot(
    queryClientWithAgents([GENERAL_ASSISTANT, PICKED_HARNESS]),
    "/bot?agent=",
  );

  expect(await view.findByRole("heading", { name: "LangGraph" })).toBeTruthy();
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe(
    "picked-harness",
  );
  expect(view.queryByText('There\'s no Bot called "".')).toBeNull();
  expect(view.queryByText("There are no Bots yet.")).toBeNull();
});

test("/bot reports a failed initial roster load instead of claiming there are no Bots", async () => {
  const view = renderBot(queryClientWithFailingAgents());

  expect(
    await view.findByText("Couldn't load your Bots. Try again in a moment."),
  ).toBeTruthy();
  expect(view.queryByText("There are no Bots yet.")).toBeNull();
});

test("/bot preserves an explicit agent, including the built-in first agent", async () => {
  const view = renderBot(
    queryClientWithAgents([GENERAL_ASSISTANT, PICKED_HARNESS]),
    "/bot?agent=general-assistant",
  );

  expect(
    await view.findByRole("heading", { name: "General Assistant" }),
  ).toBeTruthy();
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe(
    "general-assistant",
  );
});

test("/bot preserves an explicit unknown agent as a clear missing-bot state", async () => {
  const view = renderBot(
    queryClientWithAgentsAndFetchedAgent(
      [GENERAL_ASSISTANT, PICKED_HARNESS],
      "missing-agent",
      new Response(null, { status: 404 }),
    ),
    "/bot?agent=missing-agent",
  );

  expect(
    await view.findByText(
      "This Bot isn't available to you. It may have been deleted, or it isn't shared with you.",
    ),
  ).toBeTruthy();
  // A way on, to the Bots the person does have.
  expect(
    view.getByRole("button", { name: "Open Bots" }).getAttribute("href"),
  ).toBe("/bots");
  expect(view.queryByTestId("copilot-chat")).toBeNull();
});

test("/bot loads a hidden explicit agent from the detail endpoint", async () => {
  const hiddenBot = agent({
    hidden: true,
    id: "hidden-bot",
    name: "Hidden Bot",
    title: "Hidden Bot",
  });
  const view = renderBot(
    queryClientWithAgentsAndFetchedAgent(
      [GENERAL_ASSISTANT],
      "hidden-bot",
      Response.json({ bot: hiddenBot }),
    ),
    "/bot?agent=hidden-bot",
  );

  expect(await view.findByRole("heading", { name: "Hidden Bot" })).toBeTruthy();
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe("hidden-bot");
  expect(view.queryByText('There\'s no Bot called "hidden-bot".')).toBeNull();
});

test("/bot hidden lookup does not collide with the shared agent detail cache", async () => {
  const hiddenBot = agent({
    hidden: true,
    id: "hidden-bot",
    name: "Hidden Bot",
    title: "Hidden Bot",
  });
  const queryClient = queryClientWithAgentsAndFetchedAgent(
    [GENERAL_ASSISTANT],
    "hidden-bot",
    Response.json({ bot: hiddenBot }),
  );
  queryClient.setQueryData(agentKeys.detail("hidden-bot"), hiddenBot);
  const view = renderBot(queryClient, "/bot?agent=hidden-bot");

  expect(await view.findByRole("heading", { name: "Hidden Bot" })).toBeTruthy();
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe("hidden-bot");
  expect(view.queryByText('There\'s no Bot called "hidden-bot".')).toBeNull();
});

test("/bot reports an explicit agent detail load failure", async () => {
  const view = renderBot(
    queryClientWithAgentsAndFetchedAgent(
      [GENERAL_ASSISTANT],
      "error-bot",
      Response.json({ error: "detail exploded" }, { status: 500 }),
    ),
    "/bot?agent=error-bot",
  );

  expect((await view.findByRole("alert")).textContent).toBe(
    "Couldn't load this Bot. Try again in a moment.",
  );
  expect(view.queryByTestId("copilot-chat")).toBeNull();
});

test("/bot still falls back to the first agent when no picked harness exists", async () => {
  const otherAgent = agent({ id: "researcher", name: "Researcher" });
  const view = renderBot(
    queryClientWithAgents([GENERAL_ASSISTANT, otherAgent]),
  );

  expect(
    await view.findByRole("heading", { name: "General Assistant" }),
  ).toBeTruthy();
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe(
    "general-assistant",
  );
});

test("/bot opens a live Computer sidebar with ownership controls and preserves the chat", async () => {
  HTMLElement.prototype.getBoundingClientRect = () =>
    new DOMRect(0, 0, 1200, 800);
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/control"))
        return Response.json({
          holder: "bot",
          since: "2026-09-26",
          requested: false,
          transitioning: false,
          resumeSnapshotRequired: false,
          recoveryRequired: false,
        });
      return Response.json({ error: "No frame yet" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = renderBot(
    queryClientWithAgents([GENERAL_ASSISTANT, PICKED_HARNESS]),
    "/bot?agent=general-assistant",
  );
  const toggle = await view.findByRole("button", { name: "Open Computer" });
  await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
  // Taking control is offered inside the Computer, never beside the header's icon.
  expect(view.queryByRole("button", { name: "Take control" })).toBeNull();
  const chat = view.getByTestId("copilot-chat");
  fireEvent.change(view.getByRole("textbox", { name: "Chat draft" }), {
    target: { value: "Keep this conversation" },
  });
  fireEvent.click(toggle);
  const sidebarElement = await view.findByRole("region", {
    name: "Computer sidebar",
  });
  const sidebar = within(sidebarElement);
  expect(
    sidebar
      .getByRole("button", { name: "Take control" })
      .hasAttribute("disabled"),
  ).toBe(false);
  expect(
    sidebar.getByRole("button", {
      name: "Open the Bot's screen full size",
    }),
  ).toBeTruthy();
  expect(sidebar.getByRole("heading", { name: "Activity" })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Close Computer" }));
  // Poll a boolean: Bun serializes the entire Happy DOM tree when a pending
  // element is compared with null, starving the navigation this wait observes.
  await waitFor(() => expect(sidebarElement.isConnected).toBe(false));
  expect(view.getByTestId("copilot-chat")).toBe(chat);
  expect(chat.dataset.agentId).toBe("general-assistant");
  expect(view.getByDisplayValue("Keep this conversation")).toBeTruthy();
  expect(view.getByRole("button", { name: "Open Computer" })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "New conversation" }));
  await waitFor(() =>
    expect(view.getByTestId("copilot-chat").dataset.threadId).not.toBe(
      chat.dataset.threadId,
    ),
  );
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe(
    "general-assistant",
  );
});

/*
 * THE BOT PAGE'S BAR SAYS A FAILED TURN BY THE RULE A CONVERSATION DOES (`failedTurnWords`). Only a
 * run known to have done nothing may tell the person to send their message again; one that did work,
 * or whose start this page never heard, says to check first. FOUND ON STAGING 361: the conversation
 * said to check, and this bar still said the Bot's "Send your message again to try again." for the
 * same kind of run.
 */
const BOT_FAILED =
  "Proof Bot ran into a problem on its side and couldn't finish. Send your message again to try again.";
const CHECK_FIRST = FAILURE_WORDS.mayHaveStarted.words;
const failed = { type: "RUN_ERROR", message: BOT_FAILED, code: "agent_error" };
const started = { type: "RUN_STARTED", threadId: "t", runId: "r" };

test.each([
  [
    "did work first",
    () =>
      botAgent.play([
        started,
        { type: "TOOL_CALL_START", toolCallId: "c", toolCallName: "look_up" },
        { type: "TOOL_CALL_ARGS", toolCallId: "c", delta: "{}" },
        { type: "TOOL_CALL_END", toolCallId: "c" },
        failed,
      ]),
  ],
  // Its start was never heard here: what it did before it ended isn't known.
  ["this page heard only its end", () => botAgent.playEnd(failed)],
])(
  "/bot says a failed turn that %s as one to check, never to send again",
  async (_how, run) => {
    const view = renderBot(
      queryClientWithAgents([GENERAL_ASSISTANT]),
      "/bot?agent=general-assistant",
    );
    await view.findByRole("heading", { name: "General Assistant" });
    act(run);
    const bar = await view.findByTestId("bot-chat-stopped");
    expect(bar.textContent).toBe(
      "Proof Bot ran into a problem on its side and couldn't finish. " +
        CHECK_FIRST,
    );
  },
);

test("/bot keeps the Bot's own words for a failed turn heard from its start that did nothing", async () => {
  const view = renderBot(
    queryClientWithAgents([GENERAL_ASSISTANT]),
    "/bot?agent=general-assistant",
  );
  await view.findByRole("heading", { name: "General Assistant" });
  act(() => botAgent.play([started, failed]));
  const bar = await view.findByTestId("bot-chat-stopped");
  expect(bar.textContent).toBe(BOT_FAILED);
});

test("/bot?watch=true restores the live Computer panel on reload", async () => {
  HTMLElement.prototype.getBoundingClientRect = () =>
    new DOMRect(0, 0, 1200, 800);
  global.fetch = Object.assign(
    async () =>
      Response.json({
        holder: "bot",
        since: "2026-09-26",
        requested: false,
        transitioning: false,
        resumeSnapshotRequired: false,
        recoveryRequired: false,
      }),
    { preconnect: originalFetch.preconnect },
  );
  const view = renderBot(
    queryClientWithAgents([GENERAL_ASSISTANT]),
    "/bot?agent=general-assistant&watch=true",
  );
  const sidebar = within(
    await view.findByRole("region", { name: "Computer sidebar" }),
  );
  await waitFor(() =>
    expect(
      sidebar
        .getByRole("button", { name: "Take control" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe(
    "general-assistant",
  );
});
