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
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { newConversationBot } from "@/lib/agents/default-agent";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { Route as ChannelNewRoute } from "@/routes/_authed/_app/channel/new";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import {
  CONVERSATIONS_PATH,
  conversationOf,
  problem,
  ROUTE_PATH,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A NEW CONVERSATION NOBODY WAS NAMED FOR GOES TO THE BOT THE PERSON TALKS TO.
 *
 * Found in dogfooding (OpenBot Desktop 1.2.9, on OpenBot Cloud): a person with twenty-odd Bots of
 * their own, who talks to one of them every day, started a conversation with nobody in To: and it
 * opened on "LangGraph (TypeScript)", somebody else's public Bot they had never used. Where OpenBot
 * picks without the server (the router could not be reached, as Desktop's often could not that
 * day), the Bot was the picked Bot, else the first public Bot, and the roster is listed oldest
 * first: that Bot was the oldest public one.
 *
 * Now it is the Bot they last talked to (`lastConversationAt`), else their own default, else their
 * first own Bot, and only then a public one. A Bot they choose (To:, a link) is still the one.
 *
 * Everything above `fetch` is real: the `/channel/new` route, its composer, the start sequence in
 * lib/channels/start.ts and the generated client. `fetch` answers as the server does.
 */

const NativeResponse = globalThis.Response;

function bot(
  id: string,
  name: string,
  shape: Partial<AgentProfile> = {},
): AgentProfile {
  return {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    avatarSeed: id,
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
    name,
    roleDescription: "Role",
    systemOwned: false,
    title: "",
    visibility: "private",
    packageBotId: null,
    lastConversationAt: null,
    id,
    ...shape,
  };
}

// The roster as the person's was listed, oldest first, cut down.
const LANGGRAPH = bot("picked-langgraph", "LangGraph (TypeScript)", {
  mine: false,
  canManage: false,
  visibility: "public",
});
const PERSONAL = bot("picked-personal", "Personal Assistant", {
  lastConversationAt: "2026-11-23T21:05:31.033Z",
});
const NICKY = bot("agent-nicky", "Nicky - Orchestrator", {
  lastConversationAt: "2026-12-02T23:05:51.042Z",
});
const SHARED = bot("agent-shared", "Shared Assistant", {
  mine: false,
  canManage: false,
  visibility: "public",
  packageBotId: "general-assistant",
  lastConversationAt: "2026-11-30T18:04:11.536Z",
});
const ROSTER = [LANGGRAPH, PERSONAL, NICKY, SHARED];

let created: { botIds: string[] }[] = [];
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    // OpenBot couldn't reach its server's router: the composer picks.
    if (url.pathname === ROUTE_PATH && method === "POST")
      return problem(502, "Couldn't pick a Bot.");
    if (url.pathname === CONVERSATIONS_PATH && method === "POST") {
      const body = JSON.parse(String(init?.body)) as { botIds: string[] };
      created.push(body);
      return NativeResponse.json(
        {
          conversation: conversationOf({
            id: `${body.botIds[0]}-conversation`,
            name: "Conversation",
            agentIds: body.botIds,
            threadId: `${body.botIds[0]}-thread`,
            active: true,
            lastMessageAt: null,
          }),
        },
        { status: 201 },
      );
    }
    for (const entry of ROSTER)
      if (url.pathname === botGrantsPath(entry.id))
        return botGrantsResponse({ tools: [], skills: [] });
    return problem(404, "Not here.");
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  created = [];
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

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
type TestFileRouteWiring = Parameters<typeof ChannelNewRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
};
const testChannelNewRoute = ChannelNewRoute.update({
  id: "/channel/new",
  path: "/channel/new",
  getParentRoute: () => appRoute,
} as TestFileRouteWiring);
const channelRoute = createRoute({
  path: "/channel/$channelId",
  getParentRoute: () => appRoute,
  component: () => <p>Conversation opened</p>,
});
const routeTree = rootRoute.addChildren([
  authedRoute.addChildren([
    appRoute.addChildren([testChannelNewRoute, channelRoute]),
  ]),
]);

function renderNew(
  initialEntry = "/channel/new",
  roster: AgentProfile[] = ROSTER,
) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(agentKeys.list(false), roster);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return Object.assign(view, { router });
}

async function send(view: ReturnType<typeof renderNew>, text: string) {
  const editor = await view.findByRole("textbox", { name: "Message" });
  const user = userEvent.setup({ document });
  await user.click(editor);
  await user.keyboard(text);
  await waitFor(() => expect(editor.textContent).toBe(text));
  await user.keyboard("{Enter}");
}

test("with nobody in To:, the conversation opens on the Bot last talked to, never a public Bot never used", async () => {
  const view = renderNew();

  await send(
    view,
    "List everyone who reported bugs in the dogfooding channel.",
  );

  await waitFor(() => expect(created).toEqual([{ botIds: [NICKY.id] }]));
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe(
      `/channel/${NICKY.id}-conversation`,
    ),
  );
});

/*
 * FOUND BY THE NIGHTLY JOURNEY (12 Dec 2026): the Chief of Staff's pass made the person a Chief of
 * Staff and its conversation between two of their messages to their own Bot, and the next new
 * conversation opened on the Chief of Staff, because `lastConversationAt` counts any conversation's
 * start or message. A server that says when the person last talked to each Bot themselves
 * (`lastTalkedToAt`) is followed, so what OpenBot did on their behalf never takes it.
 */
test("a conversation OpenBot opened on its own never takes the Bot the person talks to", async () => {
  const CHIEF = bot("agent-chief", "Chief of Staff", {
    lastConversationAt: "2026-12-03T08:00:00.000Z",
    lastTalkedToAt: null,
  });
  const roster = [
    LANGGRAPH,
    { ...PERSONAL, lastTalkedToAt: "2026-11-23T21:05:31.033Z" },
    { ...NICKY, lastTalkedToAt: "2026-12-02T23:05:51.042Z" },
    { ...SHARED, lastTalkedToAt: null },
    CHIEF,
  ];
  const view = renderNew("/channel/new", roster);

  await send(view, "Which receipts are still unfiled?");

  await waitFor(() => expect(created).toEqual([{ botIds: [NICKY.id] }]));
  // From a server older than `lastTalkedToAt`, the roster's own times are all there is.
  const { lastTalkedToAt: _unsent, ...chiefFromAnOlderServer } = CHIEF;
  expect(
    newConversationBot([
      LANGGRAPH,
      PERSONAL,
      NICKY,
      SHARED,
      chiefFromAnOlderServer,
    ])?.id,
  ).toBe(CHIEF.id);
});

test("a public Bot the person chose by link is still the one", async () => {
  const view = renderNew(`/channel/new?agent=${LANGGRAPH.id}`);

  await view.findByRole("button", { name: `Remove ${LANGGRAPH.name}` });
  await send(view, "Hello there.");

  await waitFor(() => expect(created).toEqual([{ botIds: [LANGGRAPH.id] }]));
});

test("the order: last talked to, their own default, their first own Bot, then a public one", () => {
  const never = (entry: AgentProfile) => ({
    ...entry,
    lastConversationAt: null,
  });
  const ownGeneral = bot("ga-mine", "General Assistant", {
    packageBotId: "general-assistant",
  });

  expect(newConversationBot(ROSTER)?.id).toBe(NICKY.id);
  expect(newConversationBot([...ROSTER.map(never), ownGeneral])?.id).toBe(
    ownGeneral.id,
  );
  expect(newConversationBot(ROSTER.map(never))?.id).toBe(PERSONAL.id);
  expect(newConversationBot([LANGGRAPH, never(SHARED)])?.id).toBe(LANGGRAPH.id);
  expect(newConversationBot(undefined)).toBeUndefined();
});
