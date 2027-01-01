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
import type { ChannelSummary } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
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

/** What the server does with the filters it reads (api/openapi.yaml, listConversations). */
function serve(url: URL): Row[] {
  const params = url.searchParams;
  const q = params.get("q")?.toLowerCase();
  const shared = params.get("shared");
  const botId = params.get("botId");
  return CONVERSATIONS.filter((one) => {
    const withOthers = one.shared === true || one.agentIds.length > 1;
    if (shared === "true" && !withOthers) return false;
    if (shared === "false" && withOthers) return false;
    if (botId && !one.agentIds.includes(botId)) return false;
    if (q && !`${one.summary} ${one.name}`.toLowerCase().includes(q))
      return false;
    return true;
  });
}

let conversationReads: URLSearchParams[] = [];
const originalFetch = global.fetch;

beforeEach(() => {
  conversationReads = [];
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
  global.fetch = originalFetch;
  setCurrentOrganization(undefined);
});

async function openSearch({ listFilters = true } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  setCurrentOrganization("default");
  client.setQueryData(deploymentKeys.redesign("default"), true);
  client.setQueryData(deploymentKeys.personalOrder("default"), true);
  client.setQueryData(authKeys.currentUser(), {
    id: "me",
    role: "user",
    email: "me@example.test",
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    listFilters,
  });
  const root = createRootRoute({
    component: () => (
      <>
        <CommandMenu />
        <Outlet />
      </>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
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
  act(() => openCommandMenu());
  await within(document.body).findByRole("dialog", { name: "Search" });
  return router;
}

const screen = () => within(document.body);
const box = () => screen().getByRole("combobox", { name: "Search OpenBot" });
const options = (group: string) => {
  const found = screen().queryByRole("group", { name: group });
  return found
    ? within(found)
        .queryAllByRole("option")
        .map((option) => option.querySelector("b")?.textContent)
    : [];
};
const lastRead = () => conversationReads.at(-1) ?? new URLSearchParams();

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
  fireEvent.change(
    within(filters).getByRole("combobox", { name: "Conversations with a Bot" }),
    { target: { value: "budget" } },
  );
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
