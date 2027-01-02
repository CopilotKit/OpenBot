/**
 * A GROUP'S SUBTHREAD OPTIONS, at the top of a shared conversation in the new design, on the group
 * screen's real route (the design's `conversationMenu` for a group, P:9559-9565).
 *
 * SEEN IN REAL USE (WebKit and Chromium): a shared conversation's head had no
 * Conversation options at all, so a member had no Leave group there and its owner no Delete, and
 * the list's "All subthread options" opened a group with nothing open. The design gives whoever
 * owns it Delete, and everybody else Leave group and no Delete (H:12875); the Delete row names a
 * group, as the question it opens does. The owner of a shared one also has Leave, by the one rule
 * every menu asks (conversationEndings).
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { PARTICIPANTS_WORDS } from "@openbot/shared/participants";
import { PEOPLE_IN_GROUP } from "@openbot/shared/people-actions";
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
import { FILES_AND_LINKS } from "@/components/channels/conversation-files";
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

const CHANNEL = "group-options";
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
const GROUP: GroupFixture = {
  bots: [
    { id: "general", name: "General Assistant" },
    { id: "courier", name: "Courier" },
  ],
  people: [MORGAN, INES],
  messages: [],
};

/** Who has it open: Morgan owns it, Ines is in it. */
let me = MORGAN;
/** Every change asked of the server, as method and path. */
const writes: string[] = [];
/** What was taken away: the opening's own writes (read marks, the Bot's chat) aside. */
const removals = () => writes.filter((write) => write.startsWith("DELETE "));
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
        user: { id: me.userId, role: "user", email: me.email },
      });
    if (method === "GET" && url.pathname === conversationPath(CHANNEL))
      return Response.json({
        conversation: {
          id: CHANNEL,
          name: "General Assistant, Courier",
          summary: "Launch plan",
          botIds: ["general", "courier"],
          threadId: "t",
          active: true,
          lastMessageAt: null,
          shared: true,
        },
      });
    const bots = answerBotsList(url, init, {
      visible: [
        { id: "general", name: "General Assistant", avatarSeed: "general" },
        { id: "courier", name: "Courier", avatarSeed: "courier" },
      ],
    });
    if (bots) return bots;
    const read = answerGroupRead(url, init, CHANNEL, {
      ...GROUP,
      people: GROUP.people.map((person) => ({
        ...person,
        creator: person.userId === MORGAN.userId,
      })),
    });
    if (read) return read;
    const approvals = approvalInboxResponse(url.pathname, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    if (approvals) return approvals;
    if (method !== "GET") {
      writes.push(`${method} ${url.pathname}`);
      return new Response(null, { status: 204 });
    }
    return Response.json({ detail: "Not served." }, { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  me = MORGAN;
  writes.length = 0;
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

function opened() {
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        appRoute.addChildren([conversationRoute, channelRoute, homeRoute]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [`/group/${CHANNEL}`] }),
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

/** Opens the head's Conversation options, once its people are read. */
async function options(view: ReturnType<typeof opened>) {
  await view.findByRole(
    "heading",
    { level: 1, name: "Launch plan" },
    { timeout: 5_000 },
  );
  fireEvent.click(
    await within(header()).findByRole("button", {
      name: "Conversation options",
    }),
  );
  const menu = await view.findByRole("menu", { name: "Subthread options" });
  // Leave or Delete waits on who the person is in it, read with its people.
  await waitFor(() =>
    expect(
      within(menu).queryAllByRole("menuitem", {
        name: /^(Leave group|Delete group)$/,
      }).length,
    ).toBeGreaterThan(0),
  );
  return menu;
}

test("a member's Subthread options have Leave group and no Delete or Rename, and Leave takes only them out", async () => {
  me = INES;
  const view = opened();
  const menu = await options(view);
  expect(
    within(menu).getByRole("menuitem", { name: "Back to General Assistant" }),
  ).not.toBeNull();
  expect(
    within(menu).getByRole("menuitem", { name: PEOPLE_IN_GROUP }),
  ).not.toBeNull();
  expect(within(menu).queryByRole("menuitem", { name: /Delete/ })).toBeNull();
  expect(within(menu).queryByRole("menuitem", { name: "Rename" })).toBeNull();

  fireEvent.click(within(menu).getByRole("menuitem", { name: "Leave group" }));
  const dialog = await view.findByRole("dialog", {
    name: "Leave this conversation?",
  });
  const leave = within(dialog).getByRole("button", { name: "Leave" });
  await waitFor(() => expect(leave.hasAttribute("disabled")).toBe(false));
  fireEvent.click(leave);
  await waitFor(() =>
    expect(removals()).toEqual([
      `DELETE ${conversationPath(CHANNEL, `/members/${INES.userId}`)}`,
    ]),
  );
}, 15_000);

/*
 * A ROW NAMES THE PANEL IT OPENS. SEEN IN REAL USE (2 Jan 2027): People in this group opened a panel
 * titled "People in this conversation". Each row of these options that opens a side panel is held to
 * the panel's title, the design's words for both (PEOPLE_IN_GROUP, said once for both apps).
 */
const PANEL_ROWS = [PEOPLE_IN_GROUP, PARTICIPANTS_WORDS.title, FILES_AND_LINKS];

test("each row of a group's options that opens a side panel names it as the panel's title", async () => {
  const view = opened();
  let menu = await options(view);
  const present = within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent?.trim() ?? "")
    .filter((name) => PANEL_ROWS.includes(name));
  expect(present).toContain(PEOPLE_IN_GROUP);
  for (const [index, name] of present.entries()) {
    if (index > 0) menu = await options(view);
    fireEvent.click(within(menu).getByRole("menuitem", { name }));
    expect(
      await view.findByRole("complementary", { name }, { timeout: 5_000 }),
    ).not.toBeNull();
  }
}, 15_000);

test("its owner's Subthread options have Rename, Delete group and Leave group beside it, as its row in the list does", async () => {
  const view = opened();
  const menu = await options(view);
  expect(within(menu).getByRole("menuitem", { name: "Rename" })).not.toBeNull();
  // The owner of a shared conversation has Leave beside Delete (conversationEndings), as Slack,
  // Google Chat and Teams offer an owner both, and as the list's row menu offers it.
  expect(
    within(menu).getByRole("menuitem", { name: "Leave group" }),
  ).not.toBeNull();
  // SEEN ON THE PHONE, the same here: the row said "Delete subthread" and opened "Delete group?".
  expect(
    within(menu).queryByRole("menuitem", { name: "Delete subthread" }),
  ).toBeNull();

  fireEvent.click(within(menu).getByRole("menuitem", { name: "Delete group" }));
  // The row and the question name what it deletes, from one wording (DELETE_BY_KIND).
  const dialog = await view.findByRole("dialog", { name: "Delete group?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  // The one delete, which takes only its owner out while others are in it (deleteConversation).
  await waitFor(() =>
    expect(removals()).toEqual([`DELETE ${conversationPath(CHANNEL)}`]),
  );
}, 15_000);
