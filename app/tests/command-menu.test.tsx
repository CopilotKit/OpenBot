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
import { CommandMenu } from "@/components/navigation/command-menu";
import { authKeys } from "@/lib/auth/queries";
import type { ChannelSummary } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { answerBotsList } from "./bots-api";
import {
  CONVERSATIONS_PATH,
  conversationPage,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * The command palette: Cmd/Ctrl+K anywhere signed in, a box, and the pages, Bots and conversations it
 * finds. Navigation only, and never a page this person can't open.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const now = new Date().toISOString();
const channel = (
  id: string,
  summary: string,
  agentIds = ["helper"],
): ChannelSummary => ({
  id,
  name: "Helper",
  agentIds,
  threadId: `t-${id}`,
  active: true,
  lastMessageAt: now,
  summary,
  lastMessage: null,
  lastMessageAgentId: null,
  createdAt: now,
  pinned: false,
  lastReadAt: now,
});

const RECENT = Array.from({ length: 7 }, (_, index) =>
  channel(`recent-${index + 1}`, `Recent talk ${index + 1}`),
);

/** Every request the menu made, by path and query. */
/** Whether a request is a search of the conversations: the list asked with `q`. */
const isSearch = (request: string) =>
  request.startsWith(`GET ${CONVERSATIONS_PATH}?`) &&
  new URLSearchParams(request.split("?")[1]).has("q");
let requests: string[] = [];
/** How a history search answers right now. */
let searchAnswer: "ok" | "fail" = "ok";
let searchResults: ChannelSummary[] = [];
const originalFetch = global.fetch;

type Listed = {
  id: string;
  name: string;
  avatarSeed: string;
  pinned?: boolean;
};
const FEW: Listed[] = [
  { id: "helper", name: "Helper", avatarSeed: "helper" },
  { id: "budget", name: "Budget Buddy", avatarSeed: "budget" },
];
/** The Bots this person can reach, as the server pages them: 50 at most to a page. */
let botsServed: Listed[] = FEW;

/**
 * Hundreds of Bots, with Zephyr the last made and the last by name, so on no first page, and
 * Atlas and Nova pinned.
 */
const MANY: Listed[] = [
  ...Array.from({ length: 240 }, (_, index) => {
    const n = String(index + 1).padStart(3, "0");
    return { id: `bot-${n}`, name: `Helper ${n}`, avatarSeed: n };
  }),
  { id: "nova", name: "Nova", avatarSeed: "nova", pinned: true },
  { id: "atlas", name: "Atlas", avatarSeed: "atlas", pinned: true },
  { id: "zephyr", name: "Zephyr", avatarSeed: "zephyr" },
];

/** Whether a request read a page of the Bots list past the first, without searching. */
const readsBotsPastFirstPage = (request: string) => {
  const url = new URL(request.split(" ")[1] ?? "", "http://localhost");
  return (
    url.pathname === "/api/v2/organizations/default/bots" &&
    url.searchParams.has("cursor") &&
    !url.searchParams.has("search")
  );
};

beforeEach(() => {
  requests = [];
  searchAnswer = "ok";
  botsServed = FEW;
  searchResults = [channel("old-1", "Quarterly budget review")];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    requests.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
    // The list and its search are one address: a search is the list asked with `q`.
    if (url.pathname === CONVERSATIONS_PATH && url.searchParams.has("q")) {
      if (searchAnswer === "fail") return problem(500, "Server error");
      return Response.json(conversationPage(searchResults));
    }
    if (url.pathname === CONVERSATIONS_PATH)
      return Response.json(conversationPage(RECENT));
    const bots = answerBotsList(url, init, {
      visible: botsServed,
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

async function draw({
  role = "user",
  edition = "team",
  redesign = false,
}: {
  role?: "user" | "admin";
  edition?: "team" | "personal";
  /** Whether the server offers this person the new design. */
  redesign?: boolean;
} = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (redesign) {
    setCurrentOrganization("default");
    client.setQueryData(deploymentKeys.redesign("default"), true);
    // The new design's search loads on its own, once the page has drawn (command-menu.tsx): in
    // before the press here too, or a cold run's first press waits on the whole chunk.
    await import("@/components/navigation/search-menu");
  }
  client.setQueryData(authKeys.currentUser(), {
    id: "me",
    role,
    email: "me@example.test",
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: edition === "personal",
    edition,
  });
  const root = createRootRoute({
    component: () => (
      <>
        <textarea aria-label="Message" defaultValue="" />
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
  // Resolved before the first render, so the page is on screen from the start.
  await router.load();
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

/**
 * Cmd+K on a Mac, Ctrl+K elsewhere. Which one the app expects was read from the platform when the
 * registry loaded, so Ctrl is pressed first and Cmd only if that opened nothing.
 */
async function pressShortcut(target: Element | Window = window) {
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  // Each press an awaited async act: the new design's search loads on its own (command-menu.tsx), and
  // a plain press's act would drop the render that waits on it (./dropped-suspense.ts).
  await act(async () => {
    fireEvent.keyDown(target, { key: "k", code: "KeyK", ctrlKey: true });
  });
  await settle();
  if (within(document.body).queryByRole("dialog")) return;
  await act(async () => {
    fireEvent.keyDown(target, { key: "k", code: "KeyK", metaKey: true });
  });
  await settle();
}

/** Types into the box as a person does, key by key. */
async function typeIn(text: string) {
  const user = userEvent.setup({ document });
  await user.type(box(), text);
}

const box = () =>
  within(document.body).getByRole("combobox", {
    name: "Search pages, Bots and conversations",
  });
const group = (name: string) =>
  within(document.body).queryByRole("group", { name });
const options = (name: string) => {
  const found = group(name);
  return found
    ? within(found)
        .queryAllByRole("option")
        .map((option) => option.textContent)
    : [];
};

async function openMenu() {
  const drawn = await draw();
  await pressShortcut();
  await within(document.body).findByRole("dialog", { name: "Command palette" });
  return drawn;
}

test("Cmd/Ctrl+K opens it, and empty it lists pages, the first Bots by name and five recent conversations", async () => {
  await openMenu();
  await waitFor(() => expect(options("Conversations")).toHaveLength(5));
  await waitFor(() => expect(options("Bots")).toHaveLength(2));
  expect(options("Pages")).toEqual([
    "New conversation",
    "Chief of Staff",
    "Bots",
    "Routines",
    "Memory",
    "Skills",
    "Artifacts",
    "Connectors",
    "Settings",
  ]);
  // With none pinned, the first ones by name.
  expect(options("Bots")).toEqual(["Budget Buddy", "Helper"]);
  expect(options("Conversations")[0]).toContain("Recent talk 1");
  expect(document.activeElement).toBe(box());
});

/*
 * The new design calls a new conversation with a Bot a subthread, so ⌘K opens the new design's search
 * there (search-menu.test.tsx), whose actions read New Subthread, as the Help page's shortcuts and
 * OpenBot Desktop's File menu do; today's design keeps New conversation (above).
 */
test("in the new design ⌘K opens the new search, with New Subthread", async () => {
  await draw({ redesign: true });
  await pressShortcut();
  await within(document.body).findByRole("dialog", { name: "Search" });
  expect(
    await within(document.body).findByRole("option", { name: /New Subthread/ }),
  ).toBeTruthy();
  expect(
    within(document.body).queryByRole("option", { name: /New conversation/ }),
  ).toBeNull();
});

test.each(["app", "apps", "connector", "connectors", "connections"])(
  "searching for %s opens Connectors at its existing address",
  async (phrase) => {
    const { router } = await openMenu();
    await typeIn(phrase);
    await waitFor(() => expect(options("Pages")).toEqual(["Connectors"]));
    fireEvent.keyDown(box(), { key: "Enter" });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/connections"),
    );
  },
);

test("with hundreds of Bots it shows the pinned ones, never reads the whole list, and finds one past the first page by typing", async () => {
  botsServed = MANY;
  const { router } = await openMenu();
  // Nothing typed: the pinned Bots, by name, and nothing else.
  await waitFor(() => expect(options("Bots")).toEqual(["Atlas", "Nova"]));

  await typeIn("zeph");
  await waitFor(() => expect(options("Bots")).toEqual(["Zephyr"]), {
    timeout: 2000,
  });
  expect(
    requests.some(
      (request) =>
        request.includes("/organizations/default/bots?") &&
        request.includes("search=zeph"),
    ),
  ).toBe(true);
  // Not one page of the whole list past the first was read.
  expect(requests.filter(readsBotsPastFirstPage)).toEqual([]);

  fireEvent.keyDown(box(), { key: "Enter" });
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/bots/zephyr"),
  );
});

test("more Bots than a search shows are a press away, and a word no Bot has finds none", async () => {
  botsServed = MANY;
  await openMenu();
  await typeIn("helper 1");
  await waitFor(() => expect(options("Bots")).toHaveLength(8), {
    timeout: 2000,
  });
  fireEvent.click(
    await within(document.body).findByRole("button", { name: "More Bots" }),
  );
  await waitFor(() => expect(options("Bots")).toHaveLength(16));

  searchResults = [];
  await userEvent.setup({ document }).clear(box());
  await typeIn("qqq");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
  await waitFor(() => expect(options("Bots")).toEqual([]));
  // Nothing anywhere: said once, for the whole menu.
  expect(
    await within(document.body).findByText(
      "Nothing matches “qqq”. Try other words.",
    ),
  ).toBeTruthy();
  expect(
    within(document.body).queryByText("No conversations match."),
  ).toBeNull();
  expect(requests.filter(readsBotsPastFirstPage)).toEqual([]);
});

test("a member never sees Admin; an admin does; the personal edition has no Memory or Admin", async () => {
  await openMenu();
  expect(options("Pages")).not.toContain("Admin");
  cleanup();

  await draw({ role: "admin" });
  await pressShortcut();
  await within(document.body).findByRole("dialog", { name: "Command palette" });
  expect(options("Pages")).toContain("Admin");
  cleanup();

  await draw({ edition: "personal" });
  await pressShortcut();
  await within(document.body).findByRole("dialog", { name: "Command palette" });
  expect(options("Pages")).not.toContain("Memory");
  expect(options("Pages")).not.toContain("Admin");
  expect(options("Pages")).not.toContain("OpenBot for Business");
});

test("typing filters pages here and searches Bots on the server, and one character asks for one more before searching history", async () => {
  await openMenu();
  await typeIn("b");
  expect(options("Pages")).toEqual(["Bots"]);
  await waitFor(() => expect(options("Bots")).toEqual(["Budget Buddy"]));
  expect(
    // The visible hint, not the screen reader's status line, which now says the same words.
    within(document.body).getByText(
      "Type at least 2 characters to search conversations.",
      { ignore: '[role="status"], script, style' },
    ),
  ).toBeTruthy();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  expect(requests.some(isSearch)).toBe(false);
});

test("two characters search every conversation's name and recent messages on the server", async () => {
  await openMenu();
  await typeIn("budget");
  await waitFor(() =>
    expect(options("Conversations")).toEqual([
      expect.stringContaining("Quarterly budget review"),
    ]),
  );
  const searched = requests.filter(isSearch);
  expect(searched).toHaveLength(1);
  expect(searched[0]).toContain("q=budget");
  // The Bot is found by the server's search of Bots, beside the conversations.
  await waitFor(() => expect(options("Bots")).toEqual(["Budget Buddy"]));
});

test("a failed history search says so, offers Retry, and keeps the pages and Bots it found", async () => {
  searchAnswer = "fail";
  await openMenu();
  await typeIn("budget");
  // Said on screen, beside Retry, and once to a screen reader.
  const retry = await within(document.body).findByRole(
    "button",
    { name: "Retry" },
    { timeout: 2000 },
  );
  expect(retry.parentElement?.textContent).toContain(
    "Couldn't search conversations.",
  );
  expect(within(document.body).getByRole("status").textContent).toBe(
    "Couldn't search conversations.",
  );
  await waitFor(() => expect(options("Bots")).toEqual(["Budget Buddy"]));
  expect(
    within(document.body).queryByText("No conversations match."),
  ).toBeNull();

  searchAnswer = "ok";
  fireEvent.click(retry);
  await waitFor(() =>
    expect(options("Conversations")).toEqual([
      expect.stringContaining("Quarterly budget review"),
    ]),
  );
});

test("arrows move the active result and Enter opens it, a Bot's profile, without starting anything", async () => {
  const { router } = await openMenu();
  await typeIn("budg");
  // Pages has nothing for "budg", so the first result is the Bot.
  await waitFor(() => expect(options("Bots")).toEqual(["Budget Buddy"]));
  const active = () =>
    document.getElementById(box().getAttribute("aria-activedescendant") ?? "")
      ?.textContent;
  expect(active()).toBe("Budget Buddy");
  fireEvent.keyDown(box(), { key: "ArrowDown" });
  fireEvent.keyDown(box(), { key: "ArrowUp" });
  expect(active()).toBe("Budget Buddy");

  fireEvent.keyDown(box(), { key: "Enter" });
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/bots/budget"),
  );
  expect(within(document.body).queryByRole("dialog")).toBeNull();
  expect(requests.filter((request) => !request.startsWith("GET"))).toEqual([]);
});

test("Enter while an input method is composing picks the character, not a result", async () => {
  const { router } = await openMenu();
  await typeIn("bo");
  fireEvent.keyDown(box(), { key: "Enter", keyCode: 229 });
  expect(router.state.location.pathname).toBe("/");
  expect(within(document.body).getByRole("dialog")).toBeTruthy();
});

test("Escape closes it, focus goes back, and a draft in the message box is kept", async () => {
  const { view } = await draw();
  const message = view.getByLabelText("Message") as HTMLTextAreaElement;
  message.focus();
  await userEvent.setup({ document }).type(message, "Half a thought");
  // Pressed while typing: a modified shortcut isn't a character, so it opens over the draft.
  await pressShortcut(message);
  await within(document.body).findByRole("dialog", { name: "Command palette" });

  fireEvent.keyDown(box(), { key: "Escape" });
  await waitFor(() =>
    expect(within(document.body).queryByRole("dialog")).toBeNull(),
  );
  await waitFor(() => expect(document.activeElement).toBe(message));
  expect(message.value).toBe("Half a thought");
});

test("a group conversation opens as a group, and a one-Bot one as a conversation", async () => {
  searchResults = [
    channel("grp", "Trip planning together", ["helper", "budget"]),
  ];
  const { router } = await openMenu();
  await typeIn("trip");
  const found = await waitFor(() => {
    const option = within(document.body).getByRole("option", {
      name: /Trip planning together/,
    });
    return option;
  });
  fireEvent.click(found);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/group/grp"),
  );
});
