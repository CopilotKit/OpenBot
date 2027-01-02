/**
 * A GROUP'S LEAD BOT IS THE BOT IT WAS STARTED FROM, on the group screen's real route: its head's
 * Back and its Subthread options' "Back to …" both name that Bot.
 *
 * SEEN IN REAL USE: a plain group started with General Assistant, then
 * Knowledge, said "Back to Knowledge". The server listed a group's Bots by id, and the group menu took
 * the first as the lead, so whichever Bot's id sorted first led. The server now lists the Bot every
 * conversation was started with first (the description promises it), and the group screen reads its
 * lead as the list does (`leadBotOf`, over `botItSitsUnder`): never a Bot the person can't use.
 *
 * The ids are real-shaped (`agent_` and a random id), chosen so Knowledge's sorts first: an order by
 * id would put it ahead of General Assistant.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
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
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as GroupRoute } from "@/routes/_authed/_app/group/$channelId";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

const GENERAL = {
  id: "agent_f3b9c2d1-6a4e-4f0b-8c7d-2e1a9b5c4d30",
  name: "General Assistant",
};
const KNOWLEDGE = {
  id: "agent_2c7d1e4f-8a9b-4c3d-9e1f-5a6b7c8d9e0f",
  name: "Knowledge",
};
// Somebody else's private Bot: in the shared conversation, never one Morgan can use.
const ATLAS = {
  id: "agent_0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  name: "Atlas",
};
const MORGAN = {
  userId: "morgan",
  email: "morgan@example.test",
  name: "Morgan Reyes",
  creator: true,
};
const INES = {
  userId: "ines",
  email: "ines@example.test",
  name: "Ines Duarte",
  creator: false,
};

// Ines's own General Assistant: each person has their own, so never Morgan's.
const INES_GENERAL = {
  id: "agent_7e8f9a0b-1c2d-4e3f-8a4b-5c6d7e8f9a0b",
  name: "General Assistant",
};

/** A plain group Morgan started with General Assistant, then Knowledge. */
const PLAIN = "group_plain-lead";
/** A shared conversation Ines started with her Atlas, then General Assistant. */
const SHARED = "group_shared-lead";
/** A shared conversation Morgan started with Knowledge, then General Assistant, and added Ines to. */
const OWNED = "group_shared-owned";
/** A shared conversation Ines started with her Atlas, then her own General Assistant: none Morgan's. */
const NONE_MINE = "group_shared-none-mine";

type Conversation = {
  id: string;
  shared: boolean;
  title: string;
  bots: readonly { id: string; name: string }[];
  people: GroupFixture["people"];
};
const CONVERSATIONS: Record<string, Conversation> = {
  [PLAIN]: {
    id: PLAIN,
    shared: false,
    title: "Launch plan",
    // In the order they joined, as the server lists them.
    bots: [GENERAL, KNOWLEDGE],
    people: [MORGAN],
  },
  [SHARED]: {
    id: SHARED,
    shared: true,
    title: "Quarter review",
    bots: [ATLAS, GENERAL],
    people: [
      { ...INES, creator: true },
      { ...MORGAN, creator: false },
    ],
  },
  [OWNED]: {
    id: OWNED,
    shared: true,
    title: "Hiring plan",
    bots: [KNOWLEDGE, GENERAL],
    people: [MORGAN, INES],
  },
  [NONE_MINE]: {
    id: NONE_MINE,
    shared: true,
    title: "Board prep",
    bots: [ATLAS, INES_GENERAL],
    people: [
      { ...INES, creator: true },
      { ...MORGAN, creator: false },
    ],
  },
};

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
  document.documentElement.dataset.redesign = "";
  setCurrentOrganization("default");
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.pathname.endsWith("/deployment"))
      return Response.json({
        edition: "team",
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        sharedConversations: true,
        redesign: true,
      });
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: MORGAN.userId, role: "user", email: MORGAN.email },
      });
    for (const one of Object.values(CONVERSATIONS)) {
      if (method === "GET" && url.pathname === conversationPath(one.id))
        return Response.json({
          conversation: {
            id: one.id,
            name: one.bots.map((bot) => bot.name).join(", "),
            summary: one.title,
            botIds: one.bots.map((bot) => bot.id),
            threadId: `thread_${one.id}`,
            active: true,
            lastMessageAt: null,
            ...(one.shared ? { shared: true } : {}),
          },
        });
      const read = answerGroupRead(url, init, one.id, {
        bots: one.bots,
        people: one.people,
        messages: [],
      });
      if (read) return read;
    }
    // Morgan's own Bots: General Assistant and Knowledge, never Ines's Atlas.
    const bots = answerBotsList(url, init, {
      visible: [
        { ...GENERAL, avatarSeed: "general" },
        { ...KNOWLEDGE, avatarSeed: "knowledge" },
      ],
    });
    if (bots) return bots;
    const approvals = approvalInboxResponse(url.pathname, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    if (approvals) return approvals;
    if (method !== "GET") return new Response(null, { status: 204 });
    return Response.json({ detail: "Not served." }, { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/*
 * TanStack's generated tree wires a file route with update({ id, path, getParentRoute })
 * (app/src/routeTree.gen.ts); the update type tests see leaves those fields out, hence the cast.
 */
const rootRoute = createRootRoute({
  component: () => (
    <ShellProvider>
      <SidePanelProvider>
        <Outlet />
        <SidePanelHost />
      </SidePanelProvider>
    </ShellProvider>
  ),
});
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
const conversationRoute = GroupRoute.update({
  id: "/group/$channelId",
  path: "/group/$channelId",
  getParentRoute: () => appRoute,
} as Parameters<typeof GroupRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
});
const channelRoute = createRoute({
  path: "/channel/$channelId",
  getParentRoute: () => appRoute,
  component: () => null,
});
const homeRoute = createRoute({
  path: "/",
  getParentRoute: () => appRoute,
  component: () => null,
});

/** Where the screen is now: the router's own address. */
let pathname = () => "";

function opened(conversation: Conversation) {
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        appRoute.addChildren([conversationRoute, channelRoute, homeRoute]),
      ]),
    ]),
    history: createMemoryHistory({
      initialEntries: [`/group/${conversation.id}`],
    }),
  });
  pathname = () => router.state.location.pathname;
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const header = () =>
  document.querySelector<HTMLElement>(
    '[data-slot="conversation-header"]',
  ) as HTMLElement;

/** The head's Back and its Subthread options' first row, once its Bots and people are read. */
async function backs(conversation: Conversation) {
  const view = opened(conversation);
  await view.findByRole(
    "heading",
    { level: 1, name: conversation.title },
    { timeout: 5_000 },
  );
  // A button to a Bot's chat, or a link where none of its Bots is the person's: named for where it goes.
  const head = await within(header()).findByLabelText(/^Back to /, undefined, {
    timeout: 5_000,
  });
  fireEvent.click(
    within(header()).getByRole("button", { name: "Conversation options" }),
  );
  const menu = await view.findByRole("menu", { name: "Subthread options" });
  const row = await waitFor(() => {
    const found = menu.querySelector<HTMLElement>('[data-action="back"]');
    if (!found) throw new Error("no Back row yet");
    return found;
  });
  return {
    head: head.getAttribute("aria-label"),
    menu: row.textContent,
    row,
  };
}

const named = async (conversation: Conversation) => {
  const { head, menu } = await backs(conversation);
  return { head, menu };
};

test("a plain group started with General Assistant, then Knowledge, goes back to General Assistant", async () => {
  expect(await named(CONVERSATIONS[PLAIN] as Conversation)).toEqual({
    head: `Back to ${GENERAL.name}`,
    menu: `Back to ${GENERAL.name}`,
  });
}, 15_000);

test("the owner of a shared conversation goes back to the Bot they started it with", async () => {
  expect(await named(CONVERSATIONS[OWNED] as Conversation)).toEqual({
    head: `Back to ${KNOWLEDGE.name}`,
    menu: `Back to ${KNOWLEDGE.name}`,
  });
}, 15_000);

test("a member who can't use the lead Bot goes back to the first of its Bots they can", async () => {
  expect(await named(CONVERSATIONS[SHARED] as Conversation)).toEqual({
    head: `Back to ${GENERAL.name}`,
    menu: `Back to ${GENERAL.name}`,
  });
}, 15_000);

/*
 * SEEN IN REAL USE: a member of a shared conversation whose Bots were all the owner's (the owner's
 * private Bot, then the owner's own General Assistant) had no way back at all, in the head or the
 * options. Every conversation a person can open gives them one, and it never names a Bot they can't
 * use: here, Home.
 */
test("a member who can use none of its Bots goes back to Home, never to a Bot of the owner's", async () => {
  const { head, menu, row } = await backs(
    CONVERSATIONS[NONE_MINE] as Conversation,
  );
  expect({ head, menu }).toEqual({
    head: "Back to Home",
    menu: "Back to Home",
  });
  fireEvent.click(row);
  await waitFor(() => expect(pathname()).toBe("/"));
}, 15_000);
