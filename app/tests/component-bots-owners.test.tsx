import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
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
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { ComponentBotsPage } from "@/components/manage/component-bots-page";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import type { Bot, BotOwner } from "@/lib/api/generated/model";
import { answerBotsList, BOTS_PATH, sentRequest } from "./bots-api";
import { botComponentsPath, COMPONENTS_PATH } from "./components-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Admin > UI components > a component > Available to: every Bot in the organization with a switch,
 * and each row saying whose the Bot is.
 *
 * Every person gets their own copy of the Bots OpenBot starts with, under the one name, so the list
 * of every Bot held "General Assistant" once per person and drew six identical rows: an admin could
 * not tell whose Bot a switch was for. The organization here is production-sized: 180 people, each
 * with their own General Assistant, two of them both called Sam Lee and one with no name at all, plus
 * a Bot OpenBot made for everyone and two people's Bots that happen to share a name.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const COMPONENT = "refund_card";
const PEOPLE = 180;
const originalFetch = global.fetch;
let sent: ReturnType<typeof sentRequest>[];
let bots: Bot[];
let withheldFrom: string[];

function person(index: number): BotOwner {
  return {
    id: `user_${index}`,
    name: `Person ${String(index).padStart(3, "0")}`,
    email: `person${index}@example.com`,
    image: null,
  };
}

/**
 * A Bot as the admin list of every Bot answers it: by default somebody else's private copy of
 * General Assistant, withheld, which the server sends without its `packageBotId`.
 */
function bot(id: string, overrides: Partial<Bot> = {}): Bot {
  return {
    id,
    name: "General Assistant",
    title: "",
    roleDescription: "",
    avatarSeed: "general-assistant",
    visibility: "private",
    hidden: false,
    pinned: false,
    systemOwned: false,
    packageBotId: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    canManage: false,
    mine: false,
    withheld: true,
    assignedToMe: false,
    builtIn: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    isolationActive: false,
    isolationOffReason: null,
    ...overrides,
  };
}

const ME: BotOwner = {
  id: "user_me",
  name: "Dana Whitfield",
  email: "dana@example.com",
  image: null,
};
const SAM_ONE: BotOwner = {
  id: "user_sam1",
  name: "Sam Lee",
  email: "sam.lee@example.com",
  image: null,
};
const SAM_TWO: BotOwner = {
  id: "user_sam2",
  name: "Sam Lee",
  email: "slee@example.com",
  image: "https://images.example.com/slee.png",
};
const NAMELESS: BotOwner = {
  id: "user_nameless",
  name: null,
  email: "contractor@example.com",
  image: null,
};

function organization(): Bot[] {
  return [
    bot("ga-me", {
      mine: true,
      withheld: false,
      canManage: true,
      packageBotId: "general-assistant",
      owner: ME,
    }),
    ...Array.from({ length: PEOPLE }, (_, index) =>
      bot(`ga-${index}`, { owner: person(index) }),
    ),
    bot("ga-sam1", { owner: SAM_ONE }),
    bot("ga-sam2", { owner: SAM_TWO }),
    bot("ga-nameless", { owner: NAMELESS }),
    bot("knowledge", {
      name: "Knowledge",
      packageBotId: "knowledge",
      ownerless: true,
      withheld: false,
      visibility: "public",
    }),
    bot("research-ada", { name: "Researcher", owner: person(7) }),
    bot("research-sam", { name: "Researcher", owner: SAM_TWO }),
    bot("expenses", { name: "Expenses", owner: SAM_ONE }),
  ];
}

beforeEach(() => {
  sent = [];
  bots = organization();
  withheldFrom = ["ga-3", "ga-sam2"];
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = sentRequest(input, init);
      sent.push(request);
      const listed = answerBotsList(input, init, { visible: bots });
      if (listed) return listed;
      const path = request.path.split("?")[0];
      if (request.method === "GET" && path === COMPONENTS_PATH)
        return Response.json({
          components: [
            {
              name: COMPONENT,
              title: "Refund card",
              kind: "playground",
              published: true,
              publishedAt: "2026-11-02T10:15:00.000Z",
              description: "Show a refund.",
              source: null,
              draft: null,
              hasUnpublishedChanges: false,
              withheldFrom,
              functions: [],
              updatedBy: null,
              updatedAt: "2026-11-02T10:15:00.000Z",
            },
          ],
          nextCursor: null,
        });
      if (request.method === "PUT" || request.method === "DELETE")
        return new Response(null, { status: 204 });
      return Response.json({ detail: "Not here." }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
});

function renderScreen() {
  const root = createRootRoute({ component: Outlet });
  const list = createRoute({
    getParentRoute: () => root,
    path: "/admin/components",
    component: () => null,
  });
  const one = createRoute({
    getParentRoute: () => root,
    path: "/admin/components/$name",
    component: () => null,
  });
  const screen = createRoute({
    getParentRoute: () => root,
    path: "/admin/components/$name/bots",
    component: function Screen() {
      const { name } = screen.useParams();
      return <ComponentBotsPage name={name} />;
    },
  });
  const router = createRouter({
    history: createMemoryHistory({
      initialEntries: [`/admin/components/${COMPONENT}/bots`],
    }),
    routeTree: root.addChildren([list, one, screen]),
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <BotListScopeProvider scope="organization">
        <RouterProvider router={router as never} />
      </BotListScopeProvider>
    </QueryClientProvider>,
  );
}

/** Every switch on the screen, by what it is called. */
function switchNames(view: ReturnType<typeof render>): string[] {
  return view
    .getAllByRole("switch")
    .map((element) => element.getAttribute("aria-label") ?? "");
}

describe("Available to, with every person's copy of the same Bot", () => {
  test("asks for every Bot in the organization", async () => {
    const view = renderScreen();
    await view.findByText("Available to");
    await waitFor(() =>
      expect(
        sent.some(
          (request) =>
            request.path.startsWith(`${BOTS_PATH}?`) &&
            request.path.includes("scope=organization"),
        ),
      ).toBe(true),
    );
  });

  test("gathers the copies under one row that says how many are on", async () => {
    const view = renderScreen();
    const copies = PEOPLE + 4;
    const gathered = await view.findByText(
      `${copies} people each have one. On for ${copies - 2} of ${copies}.`,
    );
    // One row for them all until it is opened: no switch for any one person's copy yet.
    expect(view.getAllByText("General Assistant")).toHaveLength(1);
    expect(
      switchNames(view).filter((name) => name.startsWith("General Assistant")),
    ).toEqual([]);
    expect(gathered.closest("button")?.getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  test("opened, every copy names its owner, and no two switches are called the same", async () => {
    const view = renderScreen();
    fireEvent.click(await view.findByText("General Assistant"));
    await view.findByText("Person 179");

    const copyRows = [
      ...view.container.querySelectorAll<HTMLElement>("[data-bot^='ga-']"),
    ];
    expect(copyRows).toHaveLength(PEOPLE + 4);

    // Yours first, saying so.
    const first = copyRows[0] as HTMLElement;
    expect(first.getAttribute("data-bot")).toBe("ga-me");
    expect(within(first).getByText("Dana Whitfield")).toBeTruthy();
    expect(within(first).getByText("Yours")).toBeTruthy();

    // Every person by name, each once.
    for (let index = 0; index < PEOPLE; index += 1) {
      const row = view.container.querySelector(`[data-bot='ga-${index}']`);
      expect(row?.textContent).toContain(person(index).name as string);
    }

    // Two people with the same name are told apart by the address they sign in with.
    const samOne = view.container.querySelector(
      "[data-bot='ga-sam1']",
    ) as HTMLElement;
    const samTwo = view.container.querySelector(
      "[data-bot='ga-sam2']",
    ) as HTMLElement;
    expect(within(samOne).getByText("sam.lee@example.com")).toBeTruthy();
    expect(within(samTwo).getByText("slee@example.com")).toBeTruthy();
    // ...and Sam's face: their initials until their picture has loaded. A picture is drawn only once
    // it has loaded (PersonAvatar), and this DOM loads none; that a picture which loads is drawn,
    // and one that can't is initials, is held in a real browser (avatar-fallback-browser.test.tsx).
    expect(
      samTwo.querySelector('[data-slot="avatar-fallback"]')?.textContent,
    ).toBe("SL");

    // Somebody nothing has named is called by their address.
    const nameless = view.container.querySelector(
      "[data-bot='ga-nameless']",
    ) as HTMLElement;
    expect(within(nameless).getByText("contractor@example.com")).toBeTruthy();

    // A screen reader hears whose each switch is: no two are called the same.
    const names = switchNames(view);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain(
      "General Assistant, Person 000 (person0@example.com)",
    );
    expect(names).toContain("General Assistant, Sam Lee (slee@example.com)");
    expect(names).toContain("General Assistant, contractor@example.com");
    expect(names).toContain("General Assistant, Yours");

    // Each switch says whether that person's copy may answer with the component.
    const switchOf = (id: string) =>
      view.getByTestId(`grant-${COMPONENT}-${id}`).getAttribute("aria-checked");
    expect(switchOf("ga-3")).toBe("false");
    expect(switchOf("ga-sam2")).toBe("false");
    expect(switchOf("ga-sam1")).toBe("true");
  });

  test("a Bot of its own says whose it is, and everyone's Bot says so", async () => {
    const view = renderScreen();
    await view.findByText("Knowledge");
    const knowledge = view.container.querySelector(
      "[data-bot='knowledge']",
    ) as HTMLElement;
    expect(
      within(knowledge).getByText("For everyone in the organization"),
    ).toBeTruthy();
    const expenses = view.container.querySelector(
      "[data-bot='expenses']",
    ) as HTMLElement;
    expect(within(expenses).getByText("Expenses")).toBeTruthy();
    expect(within(expenses).getByText("Sam Lee")).toBeTruthy();

    // Two people's Bots that happen to share a name are gathered the same way, each with its owner.
    fireEvent.click(view.getByText("Researcher"));
    const ada = await waitFor(() => {
      const row = view.container.querySelector("[data-bot='research-ada']");
      if (!row) throw new Error("not drawn yet");
      return row as HTMLElement;
    });
    const sam = view.container.querySelector(
      "[data-bot='research-sam']",
    ) as HTMLElement;
    expect(within(ada).getByText("Person 007")).toBeTruthy();
    expect(within(sam).getByText("Sam Lee")).toBeTruthy();
    expect(within(sam).getByText("slee@example.com")).toBeTruthy();
  });

  test("switching one person's copy changes that copy and no other", async () => {
    const view = renderScreen();
    fireEvent.click(await view.findByText("General Assistant"));
    const samTwo = await view.findByTestId(`grant-${COMPONENT}-ga-sam2`);
    fireEvent.click(samTwo);
    await waitFor(() =>
      expect(sent.filter((request) => request.method !== "GET")).toHaveLength(
        1,
      ),
    );
    const write = sent.find((request) => request.method !== "GET");
    expect(write?.method).toBe("PUT");
    expect(write?.path).toBe(`${botComponentsPath("ga-sam2")}/${COMPONENT}`);
    expect(write?.key).toBeTruthy();
  });

  test("from a server that doesn't name owners, copies are still gathered and nobody else's reads as yours", async () => {
    bots = organization().map(({ owner: _owner, ...rest }) => rest);
    const view = renderScreen();
    // Without owners, the row can't say they are one per person: only how many there are.
    await view.findByText(
      `${PEOPLE + 4} Bots with this name. On for ${PEOPLE + 2} of ${PEOPLE + 4}.`,
    );
    fireEvent.click(view.getByText("General Assistant"));
    const mine = await waitFor(() => {
      const row = view.container.querySelector("[data-bot='ga-me']");
      if (!row) throw new Error("not drawn yet");
      return row as HTMLElement;
    });
    expect(within(mine).getByText("Yours")).toBeTruthy();
    const other = view.container.querySelector(
      "[data-bot='ga-0']",
    ) as HTMLElement;
    expect(within(other).getByText("Another person's")).toBeTruthy();
  });
});
