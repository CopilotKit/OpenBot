/**
 * A GROUP'S LEAD BOT IS THE BOT IT WAS STARTED FROM, on the group screen's real route: its head's
 * Back and its Subthread options' "Back to …" both name that Bot.
 *
 * FOUND IN END-TO-END (1.5 candidate 358): a plain group started with General Assistant, then
 * Knowledge, said "Back to Knowledge". The server listed a conversation's Bots by id, and every screen
 * took the first as the lead, so whichever Bot's id sorted first led. The server now lists them in the
 * order they joined (the description promises it), and every screen asks one rule for the lead
 * (`leadBotOf`), which also never offers a Bot the person can't use.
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
import { leadBotOf } from "@/lib/channels/lead";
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

/** A plain group Morgan started with General Assistant, then Knowledge. */
const PLAIN = "group_plain-lead";
/** A shared conversation Ines started with her Atlas, then General Assistant. */
const SHARED = "group_shared-lead";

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
  const head = await within(header()).findByRole(
    "button",
    { name: /^Back to / },
    { timeout: 5_000 },
  );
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
  };
}

test("a plain group started with General Assistant, then Knowledge, goes back to General Assistant", async () => {
  expect(await backs(CONVERSATIONS[PLAIN] as Conversation)).toEqual({
    head: `Back to ${GENERAL.name}`,
    menu: `Back to ${GENERAL.name}`,
  });
}, 15_000);

test("a shared conversation led by a Bot the person can't use goes back to the first of its Bots they can", async () => {
  expect(await backs(CONVERSATIONS[SHARED] as Conversation)).toEqual({
    head: `Back to ${GENERAL.name}`,
    menu: `Back to ${GENERAL.name}`,
  });
}, 15_000);

test("the lead is the Bot a conversation was started from, never one the person can't use", () => {
  const joined = [GENERAL.id, KNOWLEDGE.id];
  // The Bot it was started from, though Knowledge's id sorts first.
  expect(leadBotOf(joined)).toBe(GENERAL.id);
  expect(leadBotOf(joined, [KNOWLEDGE.id, GENERAL.id])).toBe(GENERAL.id);
  // Led by a Bot the person can't use: the first of its Bots they can.
  expect(leadBotOf([ATLAS.id, ...joined], joined)).toBe(GENERAL.id);
  // None of its Bots theirs: no lead, so nothing offers one.
  expect(leadBotOf([ATLAS.id], joined)).toBeUndefined();
  // Their Bots still being read: the Bot it was started from.
  expect(leadBotOf([ATLAS.id, ...joined], undefined)).toBe(ATLAS.id);
  // A conversation with no Bots read yet has none.
  expect(leadBotOf([], joined)).toBeUndefined();
});
