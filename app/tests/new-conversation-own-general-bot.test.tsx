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
 * A NEW CONVERSATION NOBODY WAS NAMED FOR GOES TO THE PERSON'S OWN GENERAL BOT.
 *
 * Found in dogfooding (OpenBot Desktop 1.2.9, on OpenBot Cloud): a person started a conversation
 * with nobody in To: and it opened on "LangGraph (TypeScript)", somebody else's public Bot they had
 * never used. It then became the Bot they last talked to, so a message meant for their everyday Bot
 * went to whichever specialist they had used last (harness round, 16 Dec 2026).
 *
 * Now it is their own General Assistant (or, in the personal edition, its everyday Bot): never the
 * Bot they last talked to, never a shared or public one. Without one (deleted, or the deployment
 * makes nobody their own) it is what it was: the Bot they last talked to, else their own first Bot,
 * then the organization's. A Bot they choose (To:, a link, `@`) is still the one.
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
  systemOwned: false,
  packageBotId: "general-assistant",
  lastConversationAt: "2026-11-30T18:04:11.536Z",
});
// The one OpenBot made this person (plugins/own-starters on the server): never talked to yet.
const OWN_GENERAL = bot("agent-own-general", "General Assistant", {
  systemOwned: false,
  packageBotId: "general-assistant",
  lastConversationAt: null,
  lastTalkedToAt: null,
});
const ROSTER = [
  LANGGRAPH,
  { ...PERSONAL, lastTalkedToAt: "2026-11-23T21:05:31.033Z" },
  // The Bot they last talked to.
  { ...NICKY, lastTalkedToAt: "2026-12-02T23:05:51.042Z" },
  { ...SHARED, lastTalkedToAt: "2026-11-30T18:04:11.536Z" },
  OWN_GENERAL,
];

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

test("with nobody in To:, the conversation opens on the person's own General Assistant, not the Bot they last talked to", async () => {
  const view = renderNew();

  await view.findByPlaceholderText(
    `${OWN_GENERAL.name} answers, or choose a Bot…`,
  );
  await send(
    view,
    "List everyone who reported bugs in the dogfooding channel.",
  );

  await waitFor(() => expect(created).toEqual([{ botIds: [OWN_GENERAL.id] }]));
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe(
      `/channel/${OWN_GENERAL.id}-conversation`,
    ),
  );
});

test("a public Bot the person chose by link is still the one", async () => {
  const view = renderNew(`/channel/new?agent=${LANGGRAPH.id}`);

  await view.findByRole("button", { name: `Remove ${LANGGRAPH.name}` });
  await send(view, "Hello there.");

  await waitFor(() => expect(created).toEqual([{ botIds: [LANGGRAPH.id] }]));
});

test("without a General Assistant of their own, it goes to the Bot they last talked to, as before", async () => {
  const roster = ROSTER.filter((entry) => entry.id !== OWN_GENERAL.id);
  const view = renderNew("/channel/new", roster);

  await view.findByPlaceholderText(`${NICKY.name} answers, or choose a Bot…`);
  await send(view, "Which receipts are still unfiled?");

  await waitFor(() => expect(created).toEqual([{ botIds: [NICKY.id] }]));
});

test("the rule: their own General Assistant, else the personal edition's everyday Bot, else the Bot they last talked to", () => {
  // The personal edition: no General Assistant; the Bot picked at setup, else the Personal
  // Assistant. Nobody owns either, and only a personal starter carries `instructions`.
  const pickedStarter = bot("picked-harness", "LangGraph", {
    mine: false,
    packageBotId: "picked-harness",
    instructions: "Help with everyday life.",
  });
  const personalStarter = bot("personal-assistant", "Personal Assistant", {
    mine: false,
    packageBotId: "personal-assistant",
    instructions: "Help with everyday life.",
  });
  // An organization's copy of the picked Bot, shared with everyone there.
  const orgPicked = bot("org-picked", "LangGraph", {
    mine: false,
    visibility: "public",
    packageBotId: "picked-harness",
  });

  expect(newConversationBot(ROSTER)?.id).toBe(OWN_GENERAL.id);
  expect(newConversationBot([orgPicked, ...ROSTER, pickedStarter])?.id).toBe(
    OWN_GENERAL.id,
  );
  expect(newConversationBot([personalStarter, pickedStarter])?.id).toBe(
    pickedStarter.id,
  );
  expect(newConversationBot([NICKY, personalStarter])?.id).toBe(
    personalStarter.id,
  );
  // No General Assistant of their own: as before, the Bot they last talked to, else their own
  // first Bot, else the organization's. Undefined only with no Bot at all.
  expect(
    newConversationBot([
      LANGGRAPH,
      { ...PERSONAL, lastTalkedToAt: null },
      { ...NICKY, lastTalkedToAt: "2026-12-02T23:05:51.042Z" },
      SHARED,
      orgPicked,
    ])?.id,
  ).toBe(NICKY.id);
  const untalked = { ...NICKY, lastConversationAt: null };
  expect(newConversationBot([LANGGRAPH, untalked])?.id).toBe(NICKY.id);
  expect(newConversationBot([LANGGRAPH])?.id).toBe(LANGGRAPH.id);
  expect(newConversationBot([])).toBeUndefined();
  expect(newConversationBot(undefined)).toBeUndefined();
});
