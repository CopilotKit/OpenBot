/**
 * THE TOP OF A SHARED CONVERSATION OR A GROUP IN THE NEW DESIGN, on the group screen's real route:
 * headed as the design heads a group, "Back to {Bot}", an arrow, then the conversation's title. Three
 * faults a person saw (31 Dec 2026): the heading said the Bots' names ("General Assistant, Courier",
 * which is what the server calls every conversation by its Bots) where the title belongs; a shared
 * conversation carried a "Private" tag though people are in it; and a plain group with several Bots
 * still opened the old people dialog from its header, not the design's People panel.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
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
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import { channelKeys } from "@/lib/channels/queries";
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
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

const CHANNEL = "group-heading";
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

/** A shared conversation, or a plain group as every release has had them. */
let shared = true;
/** Morgan is in it; taken out while it's open; or opening it again after being taken out. */
let outOf: "none" | "transcript" | "all" = "none";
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
    if (url.pathname.endsWith("/deployment"))
      return Response.json({
        edition: "team",
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        sharedConversations: true,
        redesign: true,
        botAdmin: true,
      });
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: MORGAN.userId, role: "user", email: MORGAN.email },
      });
    // Taken out: the server no longer finds the conversation's transcript and people for her, or,
    // opened again afterwards, the conversation itself.
    const refused =
      outOf === "all"
        ? url.pathname.startsWith(conversationPath(CHANNEL))
        : outOf === "transcript" &&
          url.pathname.startsWith(conversationPath(CHANNEL, "/"));
    if (refused)
      return problem(
        404,
        "Couldn't find that conversation.",
        "CONVERSATION_NOT_FOUND",
      );
    // As the server answers it: named by its Bots, titled by what it's about, and kept to the people
    // in it (Bot Admin's `audience.private`), which a shared conversation always is.
    if (url.pathname === conversationPath(CHANNEL))
      return Response.json({
        conversation: {
          id: CHANNEL,
          name: "General Assistant, Courier",
          summary: "Launch plan",
          botIds: ["general", "courier"],
          threadId: "t",
          active: true,
          lastMessageAt: null,
          shared,
          audience: { private: true, shareable: false },
        },
      });
    const bots = answerBotsList(url, init, {
      visible: [
        { id: "general", name: "General Assistant", avatarSeed: "general" },
        { id: "courier", name: "Courier", avatarSeed: "courier" },
      ],
    });
    if (bots) return bots;
    const read = answerGroupRead(url, init, CHANNEL, GROUP);
    if (read) return read;
    const approvals = approvalInboxResponse(url.pathname, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    if (approvals) return approvals;
    if ((init?.method ?? "GET").toUpperCase() !== "GET")
      return new Response(null, { status: 204 });
    return Response.json({ detail: "Not served." }, { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  shared = true;
  outOf = "none";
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
  // The new design's frame around the page: its side panel, where People opens.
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
// Back to a Bot opens the person's main chat with it, on its own page.
const channelRoute = createRoute({
  path: "/channel/$channelId",
  getParentRoute: () => appRoute,
  component: () => null,
});

function opened() {
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        appRoute.addChildren([conversationRoute, channelRoute]),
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

test("a shared conversation is headed Back to its Bot and its title, not its Bots' names, with no Private tag", async () => {
  const view = opened();
  const heading = await view.findByRole(
    "heading",
    { level: 1, name: "Launch plan" },
    { timeout: 5_000 },
  );
  expect(heading.id).toBe("pageHeading");
  expect(
    await within(header()).findByRole("button", {
      name: "Back to General Assistant",
    }),
  ).not.toBeNull();
  // Once Bot Admin and the people are read, still nothing says it is private.
  await view.findByRole("button", { name: "2 people · 2 Bots" });
  await settleReactWork();
  expect(header().textContent).not.toContain("General Assistant, Courier");
  expect(header().querySelector('[data-slot="conversation-privacy"]')).toBe(
    null,
  );
  expect(header().textContent).not.toContain("Private");
}, 15_000);

/*
 * FOUND ON STAGING (31 Dec 2026): a shared conversation opened at its address, with no list read, was
 * headed "New subthread", because a read by id carried no name. The read carries it now (`summary`),
 * and the header names it from the read alone; once the list holds it, the list's newer name wins.
 */
test("opened at its address with no list read, it is headed by the title its read carries", async () => {
  const view = opened();
  await view.findByRole(
    "heading",
    { level: 1, name: "Launch plan" },
    { timeout: 5_000 },
  );
  expect(queryClient.getQueryData(channelKeys.list())).toBeUndefined();
  expect(header().textContent).not.toContain("New subthread");
}, 15_000);

test("renamed in the list it is held in, the header says the new name", async () => {
  queryClient.setQueryData(channelKeys.list(), {
    pageParams: [null],
    pages: [
      {
        channels: [
          {
            id: CHANNEL,
            name: "General Assistant, Courier",
            agentIds: ["general", "courier"],
            threadId: "t",
            active: true,
            lastMessageAt: null,
            summary: "Launch plan, week two",
            lastMessage: null,
          },
        ],
        nextCursor: null,
      },
    ],
  });
  const view = opened();
  await view.findByRole(
    "heading",
    { level: 1, name: "Launch plan, week two" },
    { timeout: 5_000 },
  );
}, 15_000);

test("a plain group is headed the same way, keeps its Private tag, and opens the design's People panel", async () => {
  shared = false;
  const view = opened();
  await view.findByRole(
    "heading",
    { level: 1, name: "Launch plan" },
    { timeout: 5_000 },
  );
  // A plain group is kept to its people: Bot Admin says so, as it always has.
  await waitFor(() =>
    expect(
      header().querySelector('[data-slot="conversation-privacy"]'),
    ).not.toBeNull(),
  );
  // Its people open from the line at the top of the transcript, as a shared conversation's do;
  // the header's old people button is gone.
  expect(within(header()).queryByRole("button", { name: /people/i })).toBe(
    null,
  );
  fireEvent.click(
    await view.findByRole("button", { name: "2 people · 2 Bots" }),
  );
  const panel = await view.findByRole("complementary", {
    name: PEOPLE_IN_GROUP,
  });
  await within(panel).findByRole("list", { name: "People" });
  expect(
    panel
      .querySelector('[data-slot="shared-people"]')
      ?.getAttribute("data-kind"),
  ).toBe("group");
}, 15_000);

const accessLost = () =>
  document.querySelector('[data-slot="access-lost"]') as HTMLElement | null;

/** What her lists answer once she is in it again: its row, as the roster's next read lands. */
function listedAgain() {
  queryClient.setQueryData(channelKeys.list(), {
    pages: [
      {
        channels: [
          { id: CHANNEL, name: "General Assistant, Courier", shared: true },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [null],
  });
}

test("taken out while it's open, the top of the page shows nothing of the conversation", async () => {
  outOf = "transcript";
  const view = opened();
  await waitFor(() => expect(accessLost()).not.toBeNull(), { timeout: 5_000 });
  // The conversation was read before she was taken out; none of it is shown to her now.
  await settleReactWork();
  expect(header().querySelector("#pageHeading")).toBeNull();
  expect(within(header()).queryByRole("button", { name: /^Back to/ })).toBe(
    null,
  );
  expect(header().querySelector('[data-slot="conversation-privacy"]')).toBe(
    null,
  );
  expect(header().querySelector('[data-slot="here-now-faces"]')).toBeNull();
  expect(
    within(header()).queryByRole("button", { name: "Files and links" }),
  ).toBeNull();
  expect(header().textContent).not.toContain("General Assistant");
  expect(view.queryByRole("textbox")).toBeNull();
}, 15_000);

for (const [how, out] of [
  ["while it's open", "transcript"],
  ["opened again after being taken out", "all"],
] as const)
  test(`added back (${how}), the page comes back by itself once her list has it again`, async () => {
    outOf = out;
    const view = opened();
    await waitFor(() => expect(accessLost()).not.toBeNull(), {
      timeout: 5_000,
    });
    // Let back in: the server answers again, and her list gains the row.
    outOf = "none";
    listedAgain();
    await view.findByRole(
      "heading",
      { level: 1, name: "Launch plan" },
      { timeout: 5_000 },
    );
    await view.findByRole("button", { name: "2 people · 2 Bots" });
    expect(accessLost()).toBeNull();
  }, 15_000);
