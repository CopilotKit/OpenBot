import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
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
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  CommandMenu,
  openCommandMenu,
} from "@/components/navigation/command-menu";
import { authKeys } from "@/lib/auth/queries";
import { closeBotMaker, useBotMakerRequest } from "@/lib/bot-maker";
import type { ChannelSummary } from "@/lib/channels/queries";
import { botAdminQueryOptions, deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { answerBotsList } from "./bots-api";
import { CONVERSATIONS_PATH, conversationPage } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * The new design's search menu (scenes `search` and `filterSearch`): Cmd/Ctrl+K opens it over any
 * page; it lists the recent conversations and the design's first actions, searches on the server,
 * and narrows with the filters the server reads, the Shared filter among them, each one a chip that
 * clears it.
 *
 * The server here answers listConversations as the real one does for the filters sent: `shared=true`
 * is a conversation with another person or with more than one Bot.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const now = new Date().toISOString();
type Row = ChannelSummary & { shared?: boolean };
const row = (id: string, summary: string, more: Partial<Row> = {}): Row => ({
  id,
  name: "Helper",
  agentIds: ["helper"],
  threadId: `t-${id}`,
  active: true,
  lastMessageAt: now,
  summary,
  lastMessage: null,
  lastMessageAgentId: null,
  createdAt: now,
  pinned: false,
  lastReadAt: now,
  ...more,
});

const CONVERSATIONS: Row[] = [
  row("alone-1", "Plan the offsite"),
  row("people", "Plan with Dana", { shared: true }),
  row("alone-2", "Quarterly numbers"),
  row("two-bots", "Plan across teams", {
    agentIds: ["helper", "budget"],
    name: "Helper, Budget Buddy",
  }),
  row("alone-3", "Reading list"),
  row("budget-alone", "Budget for the plan", {
    agentIds: ["budget"],
    name: "Budget Buddy",
  }),
];

/**
 * What only the new design's sidebar lists, which the old roster leaves out (listConversations
 * `subthreads`): a subthread the person named, one nobody named or used yet, and work the Bot handed
 * out; and, with q, the person's main chat, which the sidebar lists above the Bot's subthreads.
 */
const SIDEBAR_ONLY: Row[] = [
  row("named-sub", "e2e canvas s9r8b", { driver: "person" }),
  row("blank-sub", "", { summary: null, driver: "person" }),
  // A task thread the person took over: under "You're driving", as the sidebar lists it.
  row("task", "Write the launch note", { driver: "person" }),
  row("bots-task", "Compare the venues", { driver: "bot" }),
];
const MAIN_CHAT = row("main", "e2e ask panfk", { main: true });
/**
 * A shared conversation a colleague started with their own Bot first, then Courier, and the person
 * in it, nobody having written in it yet: no name, no first words. As the server answers a search
 * for one of its people (its conversation-called-by-others test): `others` names who else is in it.
 */
const CALLED_BY_OTHERS = row("called-by-others", "", {
  summary: null,
  opening: null,
  agentIds: ["theirs", "courier"],
  name: "Their Bot, Courier",
  shared: true,
  driver: "person",
  others: { names: ["Jordan Rivera", "Courier"], more: 0 },
});
/** Whether the server has that conversation to list. */
let withCalledByOthers = false;

/**
 * Whether the server finds a row of the sidebar by q (its `sidebarTitle` and `titleHolds`): the title
 * the sidebar shows holds it, or, for a shared conversation or a group with no name and no first
 * words, the name of anybody else in it does: the people and Bots it is called by, and its Bots.
 */
const sidebarHolds = (one: Row, q: string) =>
  (one.main ? `Chat with ${one.name}` : (one.summary ?? ""))
    .toLowerCase()
    .includes(q) ||
  (!one.main &&
    (one.shared === true || one.agentIds.length > 1) &&
    !one.summary?.trim() &&
    !one.opening?.trim() &&
    [...(one.others?.names ?? []), ...one.name.split(", ")].some((name) =>
      name.toLowerCase().includes(q),
    ));

/** A test's own conversations, beside the ones every test lists. */
let extra: Row[] = [];

/** The first and last messages, which the server searches too (the conversation's name first). */
const messagesOf = (one: Row) =>
  `${one.opening ?? ""} ${one.lastMessage ?? ""}`;

/** What the server does with the filters it reads (api/openapi.yaml, listConversations). */
function serve(url: URL): Row[] {
  const params = url.searchParams;
  const q = params.get("q")?.toLowerCase();
  const shared = params.get("shared");
  const botId = params.get("botId");
  const driver = params.get("driver");
  if (params.get("subthreads") === "true")
    return [
      ...CONVERSATIONS,
      ...SIDEBAR_ONLY,
      ...(withCalledByOthers ? [CALLED_BY_OTHERS] : []),
      ...extra,
      ...(q ? [MAIN_CHAT] : []),
    ].filter((one) => {
      if (botId && !one.agentIds.includes(botId)) return false;
      if (driver && (one.driver ?? "person") !== driver) return false;
      if (
        q &&
        !sidebarHolds(one, q) &&
        !messagesOf(one).toLowerCase().includes(q)
      )
        return false;
      return true;
    });
  return [...CONVERSATIONS, ...extra, MAIN_CHAT].filter((one) => {
    const withOthers = one.shared === true || one.agentIds.length > 1;
    if (shared === "true" && !withOthers) return false;
    if (shared === "false" && withOthers) return false;
    if (botId && !one.agentIds.includes(botId)) return false;
    if (
      q &&
      !`${one.summary} ${one.name} ${messagesOf(one)}`.toLowerCase().includes(q)
    )
      return false;
    return true;
  });
}

let conversationReads: URLSearchParams[] = [];
const originalFetch = global.fetch;

beforeEach(() => {
  conversationReads = [];
  withCalledByOthers = false;
  extra = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === CONVERSATIONS_PATH) {
      conversationReads.push(url.searchParams);
      return Response.json(conversationPage(serve(url)));
    }
    const bots = answerBotsList(url, init, {
      visible: [
        { id: "helper", name: "Helper", avatarSeed: "helper" },
        { id: "budget", name: "Budget Buddy", avatarSeed: "budget" },
      ],
      pageSize: 50,
    });
    if (bots) return bots;
    return Response.json({ error: "not served" }, { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  closeBotMaker();
  global.fetch = originalFetch;
  setCurrentOrganization(undefined);
});

/** Says whether New Bot is open, as its one dialog for the app reads it (lib/bot-maker.ts). */
function BotMakerProbe() {
  return useBotMakerRequest() ? <output data-bot-maker="open" /> : null;
}

async function openSearch({
  listFilters = true,
  sidebar = false,
  at = "/",
  bugReports = false,
  role = "user",
  botAdmin = false,
} = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  setCurrentOrganization("default");
  client.setQueryData(deploymentKeys.redesign("default"), true);
  client.setQueryData(deploymentKeys.personalOrder("default"), true);
  // Where this OpenBot offers Bot admin, whose Monthly spend and Support access an admin has.
  client.setQueryData(botAdminQueryOptions().queryKey, botAdmin);
  client.setQueryData(authKeys.currentUser(), {
    id: "me",
    role,
    email: "me@example.test",
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    listFilters,
    ...(bugReports ? { bugReports: true } : {}),
    ...(sidebar ? { subthreadList: true, subthreadSearch: true } : {}),
  });
  const root = createRootRoute({
    component: () => (
      <>
        <CommandMenu />
        <BotMakerProbe />
        <Outlet />
      </>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [at] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => null,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "$",
        component: () => null,
      }),
    ]),
  });
  await router.load();
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  // The search loads on its own (command-menu.tsx), fetched once the page has drawn, so it is in
  // before anybody presses Cmd/Ctrl+K: here too, before the press, or the first test of a cold run
  // waits on the whole chunk. Then an awaited async act, which a plain act's dropped render would not
  // be (./dropped-suspense.ts).
  await import("@/components/navigation/search-menu");
  await act(async () => {
    openCommandMenu();
  });
  await within(document.body).findByRole("dialog", { name: "Search" });
  return router;
}

const screen = () => within(document.body);
const box = () => screen().getByRole("combobox", { name: "Search OpenBot" });
/** The rows under every group of that name: the conversations can be two, around the actions. */
const options = (group: string) =>
  screen()
    .queryAllByRole("group", { name: group })
    .flatMap((found) => within(found).queryAllByRole("option"))
    .map((option) => option.querySelector("b")?.textContent);
const lastRead = () => conversationReads.at(-1) ?? new URLSearchParams();

/** Picks a Bot in the filters' menu, the app's Select: opened, its option pressed, closed. */
async function chooseBot(filters: HTMLElement, name: string) {
  const menu = within(filters).getByRole("combobox", {
    name: "Conversations with a Bot",
  });
  const user = userEvent.setup({ document });
  await user.click(menu);
  // The menu's own list, drawn apart from the search's results.
  const list = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      '[data-slot="select-content"]',
    );
    if (!found) throw new Error("the menu's list isn't open");
    return found;
  });
  await user.click(within(list).getByRole("option", { name }));
  await waitFor(() => expect(menu.getAttribute("aria-expanded")).toBe("false"));
  expect(menu.textContent).toBe(name);
}

test("empty, it lists the four most recent conversations and the design's first actions", async () => {
  await openSearch();
  await waitFor(() => expect(options("Recent")).toHaveLength(4));
  const all = screen()
    .getAllByRole("option")
    .map((option) => option.querySelector("b")?.textContent);
  for (const action of [
    "New Subthread",
    "Inbox",
    "All routines",
    "Explore Bots",
    "Global settings",
  ])
    expect(all).toContain(action);
  expect(document.activeElement).toBe(box());
  // The recent list is the person's own, not archived ones.
  expect(lastRead().get("driver")).toBe("person");
  expect(lastRead().get("archived")).toBe("false");
});

test("Shared lists only the conversations with somebody else, combines with a Bot and the words, and its chip clears it", async () => {
  await openSearch();
  await waitFor(() => expect(options("Recent")).toHaveLength(4));

  fireEvent.click(
    screen().getByRole("button", { name: "Filter conversations" }),
  );
  const filters = screen().getByRole("group", { name: "Conversation filters" });
  fireEvent.click(within(filters).getByRole("checkbox", { name: "Shared" }));

  // Asked of the server, and only the shared ones come back: another person, or two Bots.
  await waitFor(() =>
    expect(options("Conversations").sort()).toEqual([
      "Plan across teams",
      "Plan with Dana",
    ]),
  );
  expect(lastRead().get("shared")).toBe("true");
  // A filter shows conversations only: no actions beside them.
  expect(
    screen().queryByRole("option", { name: /Global settings/ }),
  ).toBeNull();

  // With a Bot and words too, in one request.
  await chooseBot(filters, "Budget Buddy");
  await userEvent.setup({ document }).type(box(), "plan");
  await waitFor(
    () => expect(options("Conversations")).toEqual(["Plan across teams"]),
    { timeout: 2000 },
  );
  expect(lastRead().get("shared")).toBe("true");
  expect(lastRead().get("botId")).toBe("budget");
  expect(lastRead().get("q")).toBe("plan");
  expect(lastRead().get("order")).toBe("title-first");

  // Closed, the filters stay as chips; the Shared chip takes Shared off.
  fireEvent.click(within(filters).getByRole("button", { name: /^Show / }));
  const chips = screen().getByRole("group", { name: "Filters" });
  fireEvent.click(
    within(chips).getByRole("button", { name: "Remove filter, Shared" }),
  );
  await waitFor(() =>
    expect(options("Conversations").sort()).toEqual([
      "Budget for the plan",
      "Plan across teams",
    ]),
  );
  expect(lastRead().has("shared")).toBe(false);
  expect(
    screen().queryByRole("button", { name: "Remove filter, Shared" }),
  ).toBeNull();
  expect(document.activeElement).toBe(box());
});

test("where the server doesn't read the filters there is no filter button, and none is sent", async () => {
  await openSearch({ listFilters: false });
  await waitFor(() => expect(options("Recent")).toHaveLength(4));
  expect(
    screen().queryByRole("button", { name: "Filter conversations" }),
  ).toBeNull();
  expect(screen().queryByRole("checkbox", { name: "Shared" })).toBeNull();
  await userEvent.setup({ document }).type(box(), "plan");
  await waitFor(() => expect(lastRead().get("q")).toBe("plan"), {
    timeout: 2000,
  });
  for (const read of conversationReads)
    for (const name of ["shared", "botId", "unread", "pinned", "order"])
      expect(read.has(name)).toBe(false);
});

test("Escape closes the filters first, then the menu", async () => {
  await openSearch();
  const filter = screen().getByRole("button", { name: "Filter conversations" });
  fireEvent.click(filter);
  expect(filter.getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: "Escape",
  });
  await waitFor(() =>
    expect(filter.getAttribute("aria-expanded")).toBe("false"),
  );
  expect(screen().getByRole("dialog", { name: "Search" })).toBeTruthy();
  fireEvent.keyDown(box(), { key: "Escape" });
  await waitFor(() => expect(screen().queryByRole("dialog")).toBeNull());
});

/*
 * FOUND ON STAGING (1.5): an exact title from the sidebar ("e2e canvas s9r8b", "Write the launch
 * note") found nothing, a Bot's chip listed a main chat under an old summary, and a subthread the
 * sidebar calls "New subthread" was "New conversation". Search reads the sidebar's own set
 * (subthreads, with words a search of it and the main chats) and shows each by the sidebar's title.
 */
test("searches what the sidebar lists, by the titles the sidebar shows", async () => {
  await openSearch({ sidebar: true });
  await waitFor(() => expect(options("Recent")).toHaveLength(4));
  expect(lastRead().get("subthreads")).toBe("true");
  const typing = userEvent.setup({ document });
  // Types the words in place of what the box holds, as a person does: a key at a time.
  const search = async (words: string) => {
    const held = (box() as HTMLInputElement).value.length;
    await typing.type(box(), `${held ? `{Backspace>${held}/}` : ""}${words}`);
  };

  // A subthread's exact title, and part of a task thread's.
  await search("e2e canvas s9r8b");
  await waitFor(
    () => expect(options("Conversations")).toEqual(["e2e canvas s9r8b"]),
    { timeout: 2000 },
  );
  expect(lastRead().get("subthreads")).toBe("true");
  expect(lastRead().get("q")).toBe("e2e canvas s9r8b");
  await search("launch note");
  await waitFor(
    () => expect(options("Conversations")).toEqual(["Write the launch note"]),
    { timeout: 2000 },
  );

  // A main chat, by the title the sidebar gives it, never by an old summary.
  await search("chat with");
  await waitFor(
    () => expect(options("Conversations")).toEqual(["Chat with Helper"]),
    { timeout: 2000 },
  );

  // A Bot's chip and no words: that Bot's sidebar list, one nobody named called "New subthread".
  await search("");
  fireEvent.click(
    screen().getByRole("button", { name: "Filter conversations" }),
  );
  const filters = screen().getByRole("group", { name: "Conversation filters" });
  await chooseBot(filters, "Helper");
  await waitFor(
    () => expect(options("Conversations")).toContain("New subthread"),
    { timeout: 2000 },
  );
  expect(lastRead().get("subthreads")).toBe("true");
  expect(lastRead().get("botId")).toBe("helper");
  expect(lastRead().get("driver")).toBe("person");
  expect(options("Conversations")).toContain("Write the launch note");
  expect(options("Conversations")).not.toContain("New conversation");
});

/*
 * FOUND IN REAL USE: a shared conversation the sidebar called "Jordan Rivera, Courier, and you" was
 * not found by "Jordan". The server now finds one with no name and no first words by who else is in
 * it, and the search lists it by the title the sidebar gives it (the phone's search too:
 * mobile/tests/with-packages/subthread-scope.check.ts).
 */
test("a shared conversation nobody named or wrote in is found by a member's name, by the title the sidebar gives it", async () => {
  withCalledByOthers = true;
  await openSearch({ sidebar: true });
  await waitFor(() => expect(options("Recent")).toHaveLength(4));
  const typing = userEvent.setup({ document });
  await typing.type(box(), "jordan");
  await waitFor(
    () =>
      expect(options("Conversations")).toEqual([
        "Jordan Rivera, Courier, and you",
      ]),
    { timeout: 2000 },
  );
  expect(lastRead().get("subthreads")).toBe("true");
  expect(lastRead().get("q")).toBe("jordan");
  // A Bot after its first is one of the names it is called by.
  await typing.type(box(), "{Backspace>6/}courier");
  await waitFor(
    () =>
      expect(options("Conversations")).toEqual([
        "Jordan Rivera, Courier, and you",
      ]),
    { timeout: 2000 },
  );
});

/*
 * FOUND ON STAGING (1.5): "brief" and "morning brief" found nothing. The brief is a weekday summary
 * of the Inbox, and the design's search finds Inbox by both (its `commandLinks`).
 */
test("the morning brief finds Inbox, and Enter opens it", async () => {
  const router = await openSearch();
  const typing = userEvent.setup({ document });
  await typing.type(box(), "brief");
  await waitFor(() => expect(options("Actions")).toContain("Inbox"), {
    timeout: 2000,
  });
  await typing.type(box(), "{Backspace>5/}morning brief");
  await waitFor(() => expect(options("Actions")).toContain("Inbox"), {
    timeout: 2000,
  });
  fireEvent.keyDown(box(), { key: "Enter" });
  await waitFor(() => expect(router.state.location.pathname).toBe("/inbox"));
  expect(screen().queryByRole("dialog")).toBeNull();
});

/*
 * FOUND ON STAGING (1.5): "brief" and "needs you" listed Inbox under Actions, below conversations
 * that only held the words in a message ("briefly", "needs your answer"), so Enter opened one of
 * those. A place the words name comes before a conversation that merely mentions them; a
 * conversation whose own title holds them is named by them too, and keeps its place above.
 */
test.each([
  ["brief", "Inbox"],
  ["needs you", "Inbox"],
])(
  '"%s" lists %s before the conversations that only mention it, and Enter opens it',
  async (words) => {
    extra = [
      row("said-briefly", "Venue shortlist", {
        lastMessage: "Briefly: three venues fit the budget.",
      }),
      row("needs-answer", "Hiring loop", {
        opening: "This needs your answer by Friday.",
      }),
    ];
    const router = await openSearch();
    await userEvent.setup({ document }).type(box(), words);
    await waitFor(() => expect(options("Conversations")).toHaveLength(1), {
      timeout: 2000,
    });
    const listed = screen().getAllByRole("option");
    const inbox = screen().getByRole("option", { name: /^Inbox/ });
    const mention = screen().getByRole("option", {
      name: words === "brief" ? /^Venue shortlist/ : /^Hiring loop/,
    });
    // Inbox is the first row, the one Enter opens; the conversation is still listed, below it.
    expect(listed[0]).toBe(inbox);
    expect(listed.indexOf(mention)).toBeGreaterThan(listed.indexOf(inbox));
    expect(box().getAttribute("aria-activedescendant")).toBe(inbox.id);
    fireEvent.keyDown(box(), { key: "Enter" });
    await waitFor(() => expect(router.state.location.pathname).toBe("/inbox"));
    expect(screen().queryByRole("dialog")).toBeNull();
  },
);

test("a conversation titled by the words stays above the places, one that only mentions them goes below", async () => {
  extra = [
    row("titled", "Brief for the launch"),
    row("said-briefly", "Venue shortlist", {
      lastMessage: "Briefly: three venues fit the budget.",
    }),
  ];
  await openSearch();
  await userEvent.setup({ document }).type(box(), "brief");
  await waitFor(() => expect(options("Conversations")).toHaveLength(2), {
    timeout: 2000,
  });
  const listed = screen().getAllByRole("option");
  const at = (name: RegExp) =>
    listed.indexOf(screen().getByRole("option", { name }));
  expect(at(/^Brief for the launch/)).toBe(0);
  expect(at(/^Inbox/)).toBeGreaterThan(at(/^Brief for the launch/));
  expect(at(/^Venue shortlist/)).toBeGreaterThan(at(/^Inbox/));
});

/*
 * Seen in real use: over a Bot's chat the search opens narrowed to that Bot, and "bug" said "No
 * conversations match these filters" with no Report a bug, until the Bot's chip was removed. A
 * filter narrows conversations only: every action the words name is offered whatever filters are on.
 */
test("with a Bot's chip on, the words offer every action they offer without it, Report a bug among them", async () => {
  await openSearch({ at: "/bot?agent=helper", bugReports: true });
  const chip = await screen().findByRole("button", {
    name: "Remove filter, Helper",
  });
  const typing = userEvent.setup({ document });
  // Between them, these words name every action the search offers.
  const words = ["bug", "a", "e", "i", "o", "u"];
  const actionsFor = async () => {
    const found: Record<string, (string | undefined)[]> = {};
    for (const word of words) {
      const held = (box() as HTMLInputElement).value.length;
      await typing.type(box(), `${held ? `{Backspace>${held}/}` : ""}${word}`);
      await waitFor(() => expect(options("Actions").length).toBeGreaterThan(0));
      found[word] = options("Actions");
    }
    return found;
  };

  const withChip = await actionsFor();
  expect(withChip.bug).toContain("Report a bug");
  expect(lastRead().get("botId")).toBe("helper");
  // Nothing says no match while an action does.
  await typing.type(box(), "{Backspace}bug");
  await waitFor(
    () => expect(screen().getByRole("status").textContent).toBe("1 result"),
    { timeout: 2000 },
  );

  fireEvent.click(chip);
  await waitFor(() =>
    expect(
      screen().queryByRole("button", { name: "Remove filter, Helper" }),
    ).toBeNull(),
  );
  expect(await actionsFor()).toEqual(withChip);
});

/*
 * FOUND ON STAGING (1.5): the design's Search reaches Settings' and Admin settings' pages and New Bot,
 * and the app's found none of them. A Settings page opens from its words, an admin's page is found
 * only by an admin (never offered to a member, whose press the page would refuse), and New Bot opens.
 */
const option = (label: string) =>
  screen().queryByRole("option", { name: new RegExp(`^${label}`) });

test("a member finds a Settings page, not an admin's", async () => {
  const router = await openSearch();
  const typing = userEvent.setup({ document });
  await typing.type(box(), "monthly spend");
  await waitFor(() => expect(lastRead().get("q")).toBe("monthly spend"), {
    timeout: 2000,
  });
  expect(option("Monthly spend")).toBeNull();
  await typing.type(box(), "{Backspace>13/}push");
  await waitFor(() => expect(option("Notifications")).not.toBeNull(), {
    timeout: 2000,
  });
  fireEvent.click(option("Notifications") as HTMLElement);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/settings/notifications"),
  );
  expect(screen().queryByRole("dialog")).toBeNull();
});

test("an admin finds Monthly spend by the design's words, and it opens", async () => {
  const router = await openSearch({ role: "admin", botAdmin: true });
  await userEvent.setup({ document }).type(box(), "budget");
  await waitFor(() => expect(option("Monthly spend")).not.toBeNull(), {
    timeout: 2000,
  });
  fireEvent.click(option("Monthly spend") as HTMLElement);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/admin/spend"),
  );
});

test("New Bot opens New Bot from the search", async () => {
  await openSearch();
  await userEvent.setup({ document }).type(box(), "create bot");
  await waitFor(() => expect(option("New Bot")).not.toBeNull(), {
    timeout: 2000,
  });
  fireEvent.click(option("New Bot") as HTMLElement);
  await waitFor(() =>
    expect(document.querySelector('[data-bot-maker="open"]')).not.toBeNull(),
  );
  expect(screen().queryByRole("dialog", { name: "Search" })).toBeNull();
});

test("a found conversation opens on Enter, a group one as a group", async () => {
  const router = await openSearch();
  await userEvent.setup({ document }).type(box(), "across");
  await waitFor(
    () => expect(options("Conversations")).toEqual(["Plan across teams"]),
    { timeout: 2000 },
  );
  fireEvent.keyDown(box(), { key: "Enter" });
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/group/two-bots"),
  );
  expect(screen().queryByRole("dialog")).toBeNull();
});
