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
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BotRoster, ROSTER_SECTIONS } from "@/components/bots/bot-roster";
import { createAgentMutationOptions } from "@/lib/agents/mutations";
import { type AgentProfile, botPagesQueryOptions } from "@/lib/agents/queries";
import type { BotAttention } from "@/lib/bot-lifecycle/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { approvalInboxResponse } from "./approvals-api";
import {
  answerBotAttention,
  answerBotsList,
  attentionOf,
  BOT_ATTENTION_PATH,
} from "./bots-api";
import {
  CONVERSATIONS_PATH,
  conversationPage,
  TASKS_PATH,
  taskOf,
} from "./conversations-api";
import { CHECK_IN_ITEMS_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/**
 * The Bots roster: one list of every Bot a person can reach, replacing the Bots, Agents and Team
 * Bots screens. The harness is this repository's: `GlobalRegistrator` around the file, `cleanup`
 * after each test, a `QueryClient` per test with `retry: false`, and `fetch` stubbed per test.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function bot(overrides: Partial<AgentProfile> & { id: string }): AgentProfile {
  return {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    name: overrides.id,
    title: "Title",
    roleDescription: "Role",
    avatarSeed: "seed",
    visibility: "private",
    endpoint: null,
    builtIn: true,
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
    ...overrides,
  };
}

/** Every request the roster sent, as `METHOD path`. */
const requests: string[] = [];

/** The person's tasks, as the task list answers them. None unless a test sets some. */
let tasks: unknown[] = [];
/** How the server answers a conversation search (`q`), or none: an empty page. */
let conversationSearch: ((url: URL) => Response) | null = null;
afterEach(() => {
  tasks = [];
  conversationSearch = null;
});

/**
 * Serves the visible roster, the hidden roster, and an attention list (empty unless given,
 * `pageSize` Bots to a page), with nothing found by check-ins and no tasks.
 */
function serving(
  visible: AgentProfile[],
  hidden: AgentProfile[],
  attention: BotAttention[] = [],
  pageSize?: number,
  /** Bots to a page of the Bots list; every Bot on one page when left out. */
  listPageSize?: number,
) {
  requests.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push(`${init?.method ?? "GET"} ${url}`);
    const waiting = answerBotAttention(input, init, {
      bots: attention,
      pageSize,
    });
    if (waiting) return waiting;
    if (pathOf(url) === CHECK_IN_ITEMS_PATH)
      return Response.json({ checkInItems: [], nextCursor: null });
    if (url.split("?")[0] === TASKS_PATH)
      return Response.json({ tasks, nextCursor: null });
    if (url.split("?")[0] === CONVERSATIONS_PATH) {
      const asked = new URL(url, "http://x");
      if (asked.searchParams.has("q") && conversationSearch)
        return conversationSearch(asked);
      return Response.json({ conversations: [], nextCursor: null });
    }
    return (
      answerBotsList(input, init, {
        visible,
        hidden,
        ...(listPageSize === undefined ? {} : { pageSize: listPageSize }),
      }) ??
      // Nothing waits on the person: the inbox is read, and is empty.
      approvalInboxResponse(input) ??
      Response.json({})
    );
  }) as unknown as typeof fetch;
}

let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
});

function draw() {
  const rootRoute = createRootRoute();
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: BotRoster,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/$agentId",
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/$channelId",
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/group/$channelId",
      component: () => null,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  lastRouter = router;
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

let lastRouter: { state: { location: { pathname: string } } } | undefined;

test("sections read Pinned, Yours, Shared with you, and each Bot appears once", async () => {
  serving(
    [
      bot({ id: "favourite", name: "Favourite", pinned: true }),
      bot({ id: "mine", name: "Mine" }),
      bot({ id: "theirs", name: "Theirs", mine: false, canManage: false }),
    ],
    [],
  );
  const view = draw();
  expect(await view.findByText("Theirs")).toBeTruthy();
  const headings = [...view.container.querySelectorAll("h2")].map(
    (heading) => heading.textContent,
  );
  expect(headings).toEqual(["Pinned", "Yours", "Shared with you"]);
  expect(view.getAllByText("Favourite")).toHaveLength(1);
});

test("a row opens the Bot's own page", async () => {
  serving([bot({ id: "mine", name: "Mine" })], []);
  const view = draw();
  const row = (await view.findByText("Mine")).closest("a");
  expect(row?.getAttribute("href")).toBe("/bots/mine");
});

test("with every Bot of yours pinned, there is no empty Yours, only the way to make another", async () => {
  serving([bot({ id: "favourite", name: "Favourite", pinned: true })], []);
  const view = draw();
  expect(await view.findByText("Favourite")).toBeTruthy();
  expect(view.queryByRole("heading", { name: "Yours" })).toBeNull();
  expect(view.queryByText("All pinned")).toBeNull();
  expect(view.getByText(/^Create a Bot for a specific job\./)).toBeTruthy();
});

test("a hidden Bot is under Hidden, folded until asked for, and its row opens its page", async () => {
  serving(
    [bot({ id: "mine", name: "Mine" })],
    [bot({ id: "tucked", name: "Tucked", hidden: true })],
  );
  const view = draw();
  expect(await view.findByText("Hidden")).toBeTruthy();
  expect(view.queryByText("Tucked")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Show hidden Bots" }));
  const row = view.getByText("Tucked").closest("a");
  expect(row?.getAttribute("href")).toBe("/bots/tucked");
});

test("Done and Hidden each fold behind a Show a screen reader can tell apart", async () => {
  const now = new Date().toISOString();
  tasks = [
    taskOf({
      id: "marked",
      agentId: "mine",
      channelId: "channel_marked",
      threadId: "thread_marked",
      title: "Book the venue",
      why: null,
      origin: "delegated",
      suggestionId: null,
      sourceApp: null,
      sourceLink: null,
      originChannelId: null,
      status: "resolved",
      failure: null,
      failedAt: null,
      next: null,
      resolvedAt: now,
      createdAt: now,
      updatedAt: now,
    }),
  ];
  serving(
    [bot({ id: "mine", name: "Mine" })],
    [bot({ id: "tucked", name: "Tucked", hidden: true })],
  );
  const view = draw();
  expect(await view.findByRole("heading", { name: "Done" })).toBeTruthy();
  expect(await view.findByRole("heading", { name: "Hidden" })).toBeTruthy();
  // Each button says which section it opens, and still reads Show on screen.
  const done = view.getByRole("button", { name: "Show done tasks" });
  const hidden = view.getByRole("button", { name: "Show hidden Bots" });
  expect(done.textContent).toBe("Show");
  expect(hidden.textContent).toBe("Show");
  expect(done.getAttribute("aria-expanded")).toBe("false");
  expect(view.queryByRole("button", { name: "Show" })).toBeNull();

  fireEvent.click(done);
  expect(await view.findByText("Book the venue")).toBeTruthy();
  const hideDone = view.getByRole("button", { name: "Hide done tasks" });
  expect(hideDone.textContent).toBe("Hide");
  expect(hideDone.getAttribute("aria-expanded")).toBe("true");
  expect(view.queryByText("Tucked")).toBeNull();

  fireEvent.click(hidden);
  expect(view.getByText("Tucked")).toBeTruthy();
  expect(view.getByRole("button", { name: "Hide hidden Bots" })).toBeTruthy();
});

test("with nothing hidden there is no Hidden section", async () => {
  serving([bot({ id: "mine", name: "Mine" })], []);
  const view = draw();
  expect(await view.findByText("Mine")).toBeTruthy();
  await waitFor(() =>
    expect(
      queryClient.getQueryState(botPagesQueryOptions({ hidden: true }).queryKey)
        ?.status,
    ).toBe("success"),
  );
  expect(view.queryByText("Hidden")).toBeNull();
});

test("a roster that never loaded says so, not that you have no Bots", async () => {
  global.fetch = (async () =>
    new Response(null, { status: 500 })) as unknown as typeof fetch;
  const view = draw();
  expect(await view.findByRole("alert")).toBeTruthy();
  expect(
    view.queryByText("You don't have any Bots yet. Create one with New Bot."),
  ).toBeNull();
});

test("a failed refetch keeps the roster it already had, not the error", async () => {
  // A roster read long enough ago that the page reads each section again as it opens.
  const sections = [
    ROSTER_SECTIONS.pinned,
    ROSTER_SECTIONS.yours,
    ROSTER_SECTIONS.shared,
    ROSTER_SECTIONS.included,
  ].map((section) => botPagesQueryOptions(section).queryKey);
  for (const key of sections)
    queryClient.setQueryData(
      key,
      {
        pages: [
          {
            bots:
              key === sections[1] ? [bot({ id: "mine", name: "Mine" })] : [],
            nextCursor: null,
          },
        ],
        pageParams: [""],
      },
      { updatedAt: 0 },
    );
  global.fetch = (async () =>
    new Response(null, { status: 500 })) as unknown as typeof fetch;
  const view = draw();
  await waitFor(() =>
    expect(queryClient.getQueryState(sections[1] ?? [])?.status).toBe("error"),
  );
  expect(view.getByText("Mine")).toBeTruthy();
  expect(
    view.queryByText("Couldn't load your Bots. Try again in a moment."),
  ).toBeNull();
});

test("a Bot with something waiting stays in its own section, with its count", async () => {
  serving(
    [
      bot({ id: "mine", name: "Mine" }),
      bot({ id: "waiting", name: "Waiting", mine: false }),
    ],
    [],
    [attentionOf("waiting", "Waiting", { questions: 1, approvals: 1 })],
  );
  const view = draw();
  expect(await view.findByText("2")).toBeTruthy();
  const headings = [...view.container.querySelectorAll("h2")].map(
    (heading) => heading.textContent,
  );
  // What it waits on is on the Needs you board, by name; the Bot itself stays where it is.
  expect(headings).toEqual(["Yours", "Shared with you"]);
  expect(view.getAllByText("Waiting")).toHaveLength(1);
});

test("a Bot's check-in items are counted in the words the badge and Needs you use", async () => {
  serving(
    [bot({ id: "scout", name: "Scout", mine: false })],
    [],
    [attentionOf("scout", "Scout", { items: 2 })],
  );
  const view = draw();
  expect(await view.findByText("2 things need you")).toBeTruthy();
  expect(view.container.textContent).not.toContain("suggestion");
});

test("what each Bot waits on is read to the last page, so a Bot on the second still has its count", async () => {
  serving(
    [
      bot({ id: "first", name: "First" }),
      bot({ id: "second", name: "Second" }),
    ],
    [],
    [
      attentionOf("first", "First", { questions: 1 }),
      attentionOf("second", "Second", { approvals: 3 }),
    ],
    1,
  );
  const view = draw();
  expect(await view.findByText("3")).toBeTruthy();
  expect(view.getByText("1")).toBeTruthy();
  expect(requests).toContain(`GET ${BOT_ATTENTION_PATH}?limit=100`);
  expect(requests).toContain(
    `GET ${BOT_ATTENTION_PATH}?limit=100&cursor=from1`,
  );
  expect(requests.filter((line) => line.includes("/api/bots"))).toEqual([]);
});

test("personal edition labels starter Bots as included with OpenBot", async () => {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    edition: "personal",
  });
  serving(
    [bot({ id: "starter", name: "Starter", mine: false, systemOwned: true })],
    [],
  );
  const view = draw();
  await view.findByText("Starter");
  expect(
    view.getByRole("heading", { name: "Included with OpenBot" }),
  ).toBeTruthy();
  expect(view.queryByText("Shared with you")).toBeNull();
});

test("while the roster loads it draws rows' shape, and never says there are no Bots", async () => {
  serving([bot({ id: "mine", name: "Mine" })], []);
  const served = global.fetch;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    await gate;
    return served(input, init);
  }) as typeof fetch;
  const view = draw();
  expect(
    await view.findByRole("status", { name: "Loading your Bots" }),
  ).toBeTruthy();
  expect(view.queryByText("No Bots yet")).toBeNull();

  release();
  expect(await view.findByText("Mine")).toBeTruthy();
  expect(view.queryByRole("status", { name: "Loading your Bots" })).toBeNull();
});

const headings = (view: ReturnType<typeof draw>) =>
  [...view.container.querySelectorAll("h2")].map(
    (heading) => heading.textContent,
  );

test("personal, with only the included assistant: the assistant comes first and nothing says No Bots yet", async () => {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    edition: "personal",
  });
  serving(
    [
      bot({
        id: "assistant",
        name: "Personal Assistant",
        mine: false,
        systemOwned: true,
      }),
    ],
    [],
  );
  const view = draw();
  const assistant = await view.findByText("Personal Assistant");
  expect(headings(view)).toEqual(["Included with OpenBot"]);
  expect(view.queryByText("No Bots yet")).toBeNull();
  // The way to make one comes after the Bot that is already there.
  const prompt = view.getByText(/^Create a Bot for a specific job\./);
  expect(
    assistant.compareDocumentPosition(prompt) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(view.getByRole("link", { name: "New Bot" }).getAttribute("href")).toBe(
    "/bots?new=true",
  );
});

test("owned and included Bots: Yours, then Included with OpenBot, and no creation prompt", async () => {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    edition: "personal",
  });
  serving(
    [
      bot({ id: "mine", name: "Mine" }),
      bot({
        id: "assistant",
        name: "Assistant",
        mine: false,
        systemOwned: true,
      }),
    ],
    [],
  );
  const view = draw();
  await view.findByText("Assistant");
  expect(headings(view)).toEqual(["Yours", "Included with OpenBot"]);
  expect(view.queryByText(/^Create a Bot for a specific job\./)).toBeNull();
});

test("a team member with only shared Bots sees them, with no empty Yours above", async () => {
  serving([bot({ id: "theirs", name: "Theirs", mine: false })], []);
  const view = draw();
  await view.findByText("Theirs");
  expect(headings(view)).toEqual(["Shared with you"]);
  expect(view.queryByText("No Bots yet")).toBeNull();
  expect(view.getByText(/^Create a Bot for a specific job\./)).toBeTruthy();
});

test("with no Bots anywhere there is one empty state, with New Bot", async () => {
  serving([], []);
  const view = draw();
  expect(await view.findByText("No Bots yet")).toBeTruthy();
  expect(headings(view)).toEqual([]);
  expect(view.getAllByText(/Create a Bot for a specific job\./)).toHaveLength(
    1,
  );
  expect(view.getByRole("button", { name: "New Bot" })).toBeTruthy();
  expect(view.queryByText("Nothing shared yet")).toBeNull();
});

test("with every Bot hidden it doesn't claim there are none", async () => {
  serving([], [bot({ id: "tucked", name: "Tucked", hidden: true })]);
  const view = draw();
  expect(await view.findByText("No Bots on your list")).toBeTruthy();
  expect(view.queryByText("No Bots yet")).toBeNull();
  expect(view.getByText("Hidden")).toBeTruthy();
});

/*
 * A PAGE AT A TIME. An organization that shares hundreds of Bots used to be read whole before the
 * roster drew: every page of the list, a hundred at a time. Each section is read on its own now, its
 * first page first, and says when it has more; a search asks the server.
 */
const sharedBots = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    bot({
      id: `shared-${String(index).padStart(3, "0")}`,
      name: `Shared ${String(index).padStart(3, "0")}`,
      mine: false,
      visibility: "public",
    }),
  );

/** The Bots list requests the roster sent, by their query. */
const listQueries = () =>
  requests
    .map((request) => new URL(request.split(" ")[1] ?? "", "http://x"))
    .filter((url) => url.pathname === "/api/v2/organizations/default/bots")
    .map((url) => url.searchParams);

test("a long section draws its first page and reads the next only when asked", async () => {
  serving(
    [bot({ id: "mine", name: "Mine" }), ...sharedBots(30)],
    [],
    [],
    undefined,
    10,
  );
  const view = draw();
  // Newest first: the Bot shared last heads the section.
  expect(await view.findByText("Shared 029")).toBeTruthy();
  expect(view.getByText("Shared 020")).toBeTruthy();
  expect(view.queryByText("Shared 019")).toBeNull();
  // Each section on its own, and never the whole list.
  expect(
    listQueries().every(
      (query) => query.has("group") || query.get("hidden") === "true",
    ),
  ).toBe(true);
  expect(listQueries().some((query) => query.has("cursor"))).toBe(false);

  fireEvent.click(
    view.getByRole("button", { name: "Show more Bots shared with you" }),
  );
  expect(await view.findByText("Shared 019")).toBeTruthy();
  expect(view.getByText("Shared 010")).toBeTruthy();
  expect(view.queryByText("Shared 009")).toBeNull();
  fireEvent.click(
    view.getByRole("button", { name: "Show more Bots shared with you" }),
  );
  expect(await view.findByText("Shared 000")).toBeTruthy();
  // The last page is in: nothing more to offer.
  await waitFor(() =>
    expect(
      view.queryByRole("button", { name: "Show more Bots shared with you" }),
    ).toBeNull(),
  );
  // Yours, one Bot, never offered more.
  expect(
    view.queryByRole("button", { name: "Show more your Bots" }),
  ).toBeNull();
});

test("a search asks the server and finds a Bot past the first page", async () => {
  // The needle shared first, so read newest first it is past the section's first page.
  serving(
    [bot({ id: "needle", name: "Needle", mine: false }), ...sharedBots(30)],
    [bot({ id: "tucked", name: "Needle tucked away", hidden: true })],
    [],
    undefined,
    10,
  );
  const view = draw();
  const person = userEvent.setup({ document });
  await view.findByText("Shared 029");
  expect(view.queryByText("Needle")).toBeNull();
  const box = () => view.getByRole("searchbox", { name: "Search Bots" });
  // The design's search field: the magnifier before the words, as every search with one draws it.
  expect(
    box()
      .closest('[data-slot="input-group"]')
      ?.querySelector('[data-slot="input-group-addon"] svg'),
  ).toBeTruthy();
  await person.type(box(), "needle");
  expect(await view.findByText("Needle")).toBeTruthy();
  // The hidden Bot it found, under Hidden, where a person who hid it looks.
  expect(view.getByText("Needle tucked away")).toBeTruthy();
  expect(headings(view)).toEqual(["Hidden"]);
  expect(view.queryByText("Shared 029")).toBeNull();
  expect(listQueries().some((query) => query.get("search") === "needle")).toBe(
    true,
  );

  await person.clear(box());
  await person.type(box(), "nobody by this name");
  expect(await view.findByText("No matches")).toBeTruthy();

  await person.tripleClick(box());
  await person.keyboard("{Backspace}");
  expect(await view.findByText("Shared 029")).toBeTruthy();
});

test("hidden Bots past a page say there are more, and show more when asked", async () => {
  const tucked = Array.from({ length: 12 }, (_, index) =>
    bot({ id: `tucked-${index}`, name: `Tucked ${index}`, hidden: true }),
  );
  serving([bot({ id: "mine", name: "Mine" })], tucked, [], undefined, 10);
  const view = draw();
  expect(
    await view.findByText("More than 10 Bots you hid. Only your list changes."),
  ).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Show hidden Bots" }));
  expect(await view.findByText("Tucked 9")).toBeTruthy();
  expect(view.queryByText("Tucked 10")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Show more hidden Bots" }));
  expect(await view.findByText("Tucked 11")).toBeTruthy();
  expect(
    await view.findByText("12 Bots you hid. Only your list changes."),
  ).toBeTruthy();
});

/*
 * A WRITE WITH THE ROSTER OPEN. The sections are read a page at a time, and a Bot write puts the
 * server's answer into every list of Bots held. The page-at-a-time lists hold pages, not one array,
 * and a write that treated them as an array threw, so a new Bot was never said to be ready.
 */
test("creating a Bot with the roster open puts it in the section's pages, and nothing breaks", async () => {
  const made = bot({ id: "made", name: "Made just now" });
  serving([bot({ id: "mine", name: "Mine" })], []);
  const writes = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (
      (init?.method ?? "GET").toUpperCase() === "POST" &&
      new URL(String(input), "http://x").pathname ===
        "/api/v2/organizations/default/bots"
    )
      return Response.json({ bot: made }, { status: 201 });
    return writes(input, init);
  }) as unknown as typeof fetch;
  const view = draw();
  expect(await view.findByText("Mine")).toBeTruthy();

  const created = await queryClient
    .getMutationCache()
    .build(queryClient, createAgentMutationOptions(queryClient))
    .execute({ name: "Made just now" } as never);
  expect(created.id).toBe("made");
  expect(view.getByText("Mine")).toBeTruthy();
});

/** The Bots' names under one section's heading, top to bottom. */
function namesIn(view: ReturnType<typeof draw>, title: string): string[] {
  const heading = [...view.container.querySelectorAll("h2")].find(
    (each) => each.textContent === title,
  );
  const section = heading?.closest("section");
  // Each Bot is a card, a link to its page, in the section's order; its name is the card's title.
  const cards = [...(section?.querySelectorAll('a[href^="/bots/"]') ?? [])];
  if (cards.length > 0)
    return cards.map(
      (card) => card.querySelector("[title]")?.getAttribute("title") ?? "",
    );
  // A section of rows (the conversations a search found): each row's title.
  return [...(section?.querySelectorAll('[data-slot="item-title"]') ?? [])].map(
    (each) => each.textContent ?? "",
  );
}

/*
 * NEWEST FIRST. Reported in dogfooding: a Bot somebody just made landed at the foot of Yours, read
 * oldest first, and past the first page once Yours was long. Yours and Shared with you are read
 * newest first; Pinned and Included keep their order.
 */
test("Yours and Shared with you list the Bot made last first; Pinned and Included keep their order", async () => {
  // In the server's own order, oldest first.
  serving(
    [
      bot({ id: "pin-a", name: "Pinned A", pinned: true }),
      bot({ id: "pin-b", name: "Pinned B", pinned: true }),
      bot({ id: "old", name: "Old one" }),
      bot({ id: "shared-old", name: "Shared old", mine: false }),
      bot({ id: "new", name: "New one" }),
      bot({ id: "shared-new", name: "Shared new", mine: false }),
    ],
    [],
  );
  const view = draw();
  expect(await view.findByText("New one")).toBeTruthy();
  expect(namesIn(view, "Yours")).toEqual(["New one", "Old one"]);
  expect(namesIn(view, "Shared with you")).toEqual([
    "Shared new",
    "Shared old",
  ]);
  expect(namesIn(view, "Pinned")).toEqual(["Pinned A", "Pinned B"]);
  const asked = listQueries();
  const orderOf = (group: string) =>
    asked.find((query) => query.get("group") === group)?.get("orderBy");
  expect(orderOf("mine")).toBe("newest");
  expect(orderOf("shared")).toBe("newest");
  // Asked for, in the server's own order.
  expect(orderOf("pinned")).toBeNull();
  expect(orderOf("included")).toBeNull();
});

test("a Bot just made is at the top of Yours at once, past a long first page, and stays there", async () => {
  // Yours longer than a page: oldest first, a new Bot would be on no page drawn.
  const older = Array.from({ length: 12 }, (_, index) =>
    bot({
      id: `older-${index}`,
      name: `Older ${String(index).padStart(2, "0")}`,
    }),
  );
  const visible = [...older];
  serving(visible, [], [], undefined, 10);
  const made = bot({ id: "made", name: "Made just now" });
  const reads = global.fetch;
  // The list read again after the write is held until released, so "at once" means before it.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let createdYet = false;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://x").pathname;
    const method = (init?.method ?? "GET").toUpperCase();
    if (path === "/api/v2/organizations/default/bots" && method === "POST") {
      // The server has it from now on, made last.
      visible.push(made);
      createdYet = true;
      return Response.json({ bot: made }, { status: 201 });
    }
    if (path === "/api/v2/organizations/default/bots" && createdYet) await held;
    return reads(input, init);
  }) as unknown as typeof fetch;
  const view = draw();
  expect(await view.findByText("Older 11")).toBeTruthy();
  expect(namesIn(view, "Yours")[0]).toBe("Older 11");

  await queryClient
    .getMutationCache()
    .build(queryClient, createAgentMutationOptions(queryClient))
    .execute({ name: "Made just now" } as never);
  // At once, while the list read again is still held.
  await waitFor(() => expect(namesIn(view, "Yours")[0]).toBe("Made just now"));
  expect(queryClient.isFetching()).toBeGreaterThan(0);
  // And still there once it has been read again, once only.
  release();
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  const yours = namesIn(view, "Yours");
  expect(yours[0]).toBe("Made just now");
  expect(yours.filter((name) => name === "Made just now")).toHaveLength(1);
  expect(yours).toHaveLength(10);
});

/*
 * THE BOTS SEARCH FINDS CONVERSATIONS TOO (Atai, in dogfooding): where the server offers it
 * (`conversationSearchWords`), the Bots that match come first and then a Conversations section,
 * each conversation found by its own words and named with its Bot, opening it. Bots alone where the
 * server doesn't offer it.
 */
const QUOTE =
  "Northwind is cheapest on paper, but once freight is added the Acme invoice for the Q3 hardware refresh comes in lower overall.";

/** A conversation as the search answers it, in the app's names. */
function found(
  id: string,
  agentIds: string[],
  summary: string | null,
  lastMessage: string | null,
) {
  return {
    id,
    name: "",
    agentIds,
    threadId: id,
    active: true,
    summary,
    opening: "Compare the supplier quotes",
    lastMessage,
    lastMessageAt: "2026-12-01T10:00:00.000Z",
    lastMessageAgentId: agentIds[0] ?? null,
    createdAt: "2026-12-01T09:00:00.000Z",
    pinned: false,
    lastReadAt: "2026-12-01T10:00:00.000Z",
  };
}

/** Every conversation search the page sent, by its query. */
const conversationSearches = () =>
  requests
    .map((request) => new URL(request.split(" ")[1] ?? "", "http://x"))
    .filter(
      (url) => url.pathname === CONVERSATIONS_PATH && url.searchParams.has("q"),
    )
    .map((url) => url.searchParams);

function offerConversationSearch() {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    edition: "team",
    conversationSearchWords: true,
  });
}

test("the search lists the Bots that match, then the conversations that match with their Bot, each opening the conversation", async () => {
  offerConversationSearch();
  serving(
    [
      bot({ id: "finance", name: "Finance Ops" }),
      bot({ id: "research", name: "Research" }),
    ],
    [],
  );
  conversationSearch = (url) =>
    Response.json(
      conversationPage(
        url.searchParams.get("q") === "finance"
          ? [
              found("f1", ["finance"], "Hardware budget", QUOTE),
              found("g1", ["finance", "research"], "Vendor shortlist", QUOTE),
            ]
          : [],
        "page/2",
      ),
    );
  const view = draw();
  const person = userEvent.setup({ document });
  await view.findByText("Research");
  const box = () => view.getByRole("searchbox", { name: "Search Bots" });
  expect(box().getAttribute("placeholder")).toBe(
    "Search Bots and conversations",
  );
  await person.type(box(), "finance");

  // The Bot first, then the conversations under their own heading.
  expect(
    await view.findByRole("heading", { name: "Conversations" }),
  ).toBeTruthy();
  expect(namesIn(view, "Conversations")).toEqual([
    "Hardware budget",
    "Vendor shortlist",
  ]);
  const one = view.getByRole("link", { name: /Hardware budget/ });
  expect(one.textContent).toContain("Finance Ops");
  expect(one.getAttribute("href")).toBe("/channel/f1");
  const group = view.getByRole("link", { name: /Vendor shortlist/ });
  expect(group.textContent).toContain("Finance Ops, Research");
  expect(group.getAttribute("href")).toBe("/group/g1");
  const theBot = view.container.querySelector('a[href="/bots/finance"]');
  expect(
    (theBot?.compareDocumentPosition(one) ?? 0) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // By their own words, so a Bot's name never brings every conversation with it.
  expect(conversationSearches().at(-1)?.get("match")).toBe("words");

  // The next page when asked.
  conversationSearch = () =>
    Response.json(
      conversationPage([found("f2", ["finance"], "Freight costs", null)]),
    );
  await person.click(
    view.getByRole("button", { name: "Show more conversations that match" }),
  );
  expect(await view.findByText("Freight costs")).toBeTruthy();
  expect(conversationSearches().at(-1)?.get("cursor")).toBe("page/2");

  await person.click(one);
  await waitFor(() =>
    expect(lastRouter?.state.location.pathname).toBe("/channel/f1"),
  );
});

test("a conversation that matches when no Bot does is listed, and No matches is said only when neither does", async () => {
  offerConversationSearch();
  serving([bot({ id: "finance", name: "Finance Ops" })], []);
  conversationSearch = (url) =>
    Response.json(
      conversationPage(
        url.searchParams.get("q") === "acme"
          ? [found("f1", ["finance"], "Hardware budget", QUOTE)]
          : [],
      ),
    );
  const view = draw();
  const person = userEvent.setup({ document });
  await view.findByText("Finance Ops");
  const box = () => view.getByRole("searchbox", { name: "Search Bots" });
  await person.type(box(), "acme");
  const row = await view.findByRole("link", { name: /Hardware budget/ });
  // Its Bot, and where the search was found in it.
  expect(row.textContent).toContain("Finance Ops · ");
  expect(row.textContent).toContain("Acme invoice");
  expect(view.queryByText("No matches")).toBeNull();

  await person.clear(box());
  await person.type(box(), "nothing like it");
  expect(await view.findByText("No matches")).toBeTruthy();
  expect(view.getAllByText("No matches")).toHaveLength(1);
  expect(view.queryByRole("heading", { name: "Conversations" })).toBeNull();
});

test("where the server doesn't offer it, the search finds Bots alone and asks for no conversations", async () => {
  serving([bot({ id: "finance", name: "Finance Ops" })], []);
  conversationSearch = () =>
    Response.json(
      conversationPage([found("f1", ["finance"], "Hardware budget", QUOTE)]),
    );
  const view = draw();
  const person = userEvent.setup({ document });
  await view.findByText("Finance Ops");
  const box = () => view.getByRole("searchbox", { name: "Search Bots" });
  expect(box().getAttribute("placeholder")).toBe("Search by name");
  await person.type(box(), "finance");
  await waitFor(() =>
    expect(
      listQueries().some((query) => query.get("search") === "finance"),
    ).toBe(true),
  );
  expect(await view.findByText("Finance Ops")).toBeTruthy();
  expect(view.queryByRole("heading", { name: "Conversations" })).toBeNull();
  expect(view.queryByText("Hardware budget")).toBeNull();
  expect(conversationSearches()).toEqual([]);
});
