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
  type AnyRoute,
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
import userEvent from "@testing-library/user-event";
import { ComponentBotsPage } from "@/components/manage/component-bots-page";
import { PluginBotPage } from "@/components/manage/plugin-bot-page";
import { PluginPage } from "@/components/manage/plugin-page";
import { PluginToolPage } from "@/components/manage/plugin-tool-page";
import { SkillPage } from "@/components/manage/skill-page";
import { SkillsPage } from "@/components/manage/skills-page";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import type { Bot } from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
import { pluginKeys } from "@/lib/plugins/queries";
import { Route as ComponentRoute } from "@/routes/_authed/admin/components/$name";
import {
  type AppsFixture,
  answerAppsApi,
  seedAppReads,
  type TodayServer,
} from "./apps-api";
import {
  answerBotsPage,
  botListReads,
  idReads,
  largeOrganization,
  listedBot,
} from "./bots-list-server";
import { COMPONENTS_PATH } from "./components-api";
import { settleReactWork } from "./settle-react-work";
import { SKILLS_PATH, skillsResponse, type TodaySkill } from "./skills-api";

/**
 * Admin's screens that list Bots to give something to, in an organization of more Bots than two
 * pages: 260 people with their own copy of General Assistant, 40 Bots of their own, and two made for
 * everyone, as listBots answers them a page at a time (bots-list-server.ts).
 *
 * Every one of these screens read the whole organization, a hundred Bots at a time and one page
 * after another, before it drew a row. Now each reads the first page, in name order, and the next
 * only when Show more is pressed; a search asks the server, so a Bot on no page read yet is found;
 * and where a screen needs only some Bots (one Bot's own page), it reads those by id.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
let paths: string[];
let organization: Bot[];
let withheldFrom: string[];
let skills: TodaySkill[];

const COMPONENT = "refund_card";

const tool = (grantedTo: string[]) => ({
  name: "look_up_stock",
  ref: "fernhill-seed-shop/look_up_stock",
  description: "Look up seed stock.",
  serverId: "fernhill-seed-shop",
  inputSchema: {},
  effect: "read" as const,
  destructive: false,
  grantedTo,
});

let shop: TodayServer;

const apps = (): AppsFixture => ({
  catalogue: [],
  servers: [shop],
  botsMayCallBack: true,
  redirectUri: null,
  composioConfigured: true,
  provider: "composio",
  authorizesPerAction: false,
});

beforeEach(() => {
  paths = [];
  idReads.length = 0;
  organization = largeOrganization();
  withheldFrom = [];
  skills = [];
  shop = {
    id: "fernhill-seed-shop",
    title: "Fernhill Seed Shop",
    vendor: "Fernhill",
    url: "https://shop.example/mcp",
    summary: "Seed stock.",
    docsUrl: "",
    provenance: "first-party",
    hasCredential: true,
    toolsRefreshedAt: null,
    lastError: null,
    addedBy: "me",
    dynamicClient: false,
    authScheme: null,
    tools: [tool(["ga-200", "hidden-helper"])],
    withdrawn: [],
    accountMode: null,
    sharedVendorConnected: false,
    ownerGrants: "any",
    ownerGrantsChosen: null,
  } as TodayServer;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://openbot.invalid");
      paths.push(`${url.pathname}${url.search}`);
      const method = (init?.method ?? "GET").toUpperCase();
      // listBots and readBots (a POST that writes nothing) before the writes.
      const listed = answerBotsPage(input, init, organization);
      if (listed) return listed;
      if (method !== "GET") return new Response(null, { status: 204 });
      if (url.pathname === COMPONENTS_PATH)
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
      if (url.pathname === SKILLS_PATH) return skillsResponse(skills);
      return (
        answerAppsApi(input, init, apps()) ??
        Response.json({ detail: "Not here." }, { status: 404 })
      );
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
});

/** A Bot this admin hid from their own list, which holds the shop's tool. */
const hiddenHelper = () =>
  listedBot("hidden-helper", {
    name: "Hidden Helper",
    hidden: true,
    mine: true,
    withheld: false,
    owner: {
      id: "user_me",
      name: "Dana Whitfield",
      email: "dana@example.com",
      image: null,
    },
  });

/** The listBots reads the screen made (reads of some Bots by id are readBots, `idReads`). */
function listReads() {
  return botListReads(paths);
}

/** No read went past a first page: every Bot in the organization was never read. */
function onlyFirstPages() {
  const reads = listReads();
  expect(reads.length).toBeGreaterThan(0);
  for (const query of reads) {
    expect(query.get("cursor")).toBeNull();
    expect(query.get("orderBy")).toBe("name");
  }
}

function draw(
  path: string,
  routes: (root: ReturnType<typeof createRootRoute>) => unknown[],
) {
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: root.addChildren(routes(root as never) as AnyRoute[]),
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  seedAppReads(client, apps());
  client.setQueryData(pluginKeys.connections(), { connections: [] });
  return render(
    <QueryClientProvider client={client}>
      <BotListScopeProvider scope="organization">
        <RouterProvider router={router as never} />
      </BotListScopeProvider>
    </QueryClientProvider>,
  );
}

const at = (
  root: ReturnType<typeof createRootRoute>,
  path: string,
  component: () => React.ReactNode = () => null,
) => createRoute({ getParentRoute: () => root, path, component });

function availableTo() {
  return draw(`/admin/components/${COMPONENT}/bots`, (root) => [
    at(root, "/admin/components"),
    at(root, "/admin/components/$name"),
    at(root, "/admin/components/$name/bots", () => (
      <ComponentBotsPage name={COMPONENT} />
    )),
  ]);
}

describe("UI components, Available to", () => {
  test("reads one page by name, and Show more reads the next", async () => {
    withheldFrom = ["ga-010"];
    const view = availableTo();
    // The first page ends inside the General Assistants: the row says how many so far, not a total.
    await view.findByText("60 people so far. On for 59 of these.");
    onlyFirstPages();
    expect(listReads()).toHaveLength(1);
    expect(listReads()[0]?.get("scope")).toBe("organization");
    expect(listReads()[0]?.get("limit")).toBe("100");

    fireEvent.click(view.getByRole("button", { name: "Show more" }));
    await view.findByText("160 people so far. On for 159 of these.");
    const second = listReads()[1];
    expect(second?.get("cursor")).not.toBeNull();

    fireEvent.click(view.getByRole("button", { name: "Show more" }));
    fireEvent.click(await view.findByRole("button", { name: "Show more" }));
    // Every copy read: the row counts them all, and there is nothing more to show.
    await view.findByText("260 people each have one. On for 259 of 260.");
    expect(view.getByText("Zephyr Ledger")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  test("a search asks the server, so a Bot on no page read yet is found, and no match says so", async () => {
    const view = availableTo();
    await view.findByText("Assistant 00");
    expect(view.queryByText("Zephyr Ledger")).toBeNull();
    const user = userEvent.setup({ document });
    await user.type(
      view.getByRole("searchbox", { name: "Search Bots" }),
      "zeph",
    );
    await view.findByText("Zephyr Ledger");
    expect(listReads().at(-1)?.get("search")).toBe("zeph");
    expect(view.queryByText("Assistant 00")).toBeNull();

    // Typed, not set: the box is a Base UI input, which reads keystrokes.
    await user.clear(view.getByRole("searchbox", { name: "Search Bots" }));
    await user.type(
      view.getByRole("searchbox", { name: "Search Bots" }),
      "nobody by this name",
    );
    await view.findByText("No matches");
    expect(
      view.getByText(
        'No Bot matches "nobody by this name". Clear the search to see them all.',
      ),
    ).toBeTruthy();
    expect(listReads().at(-1)?.get("search")).toBe("nobody by this name");
    onlyFirstPages();
  });

  test("its switch still writes that one Bot's grant", async () => {
    const view = availableTo();
    const knowledge = await (async () => {
      const user = userEvent.setup({ document });
      await user.type(
        await view.findByRole("searchbox", { name: "Search Bots" }),
        "knowledge",
      );
      return view.findByTestId(`grant-${COMPONENT}-knowledge`);
    })();
    fireEvent.click(knowledge);
    await waitFor(() =>
      expect(
        paths.some((path) =>
          path.endsWith(`/bots/knowledge/components/${COMPONENT}`),
        ),
      ).toBe(true),
    );
  });
});

describe("a component's page, Available to's summary", () => {
  /** The app's own route for a component's page, placed as the generated tree places it. */
  function componentPage() {
    return draw(`/admin/components/${COMPONENT}`, (root) => [
      (ComponentRoute as unknown as { update: (o: unknown) => unknown }).update(
        {
          id: "/admin/components/$name",
          path: "/admin/components/$name",
          getParentRoute: () => root,
        },
      ),
      at(root, "/admin/components"),
      at(root, "/admin/components/$name/bots"),
    ]);
  }

  test("past one page, counts the Bots it is withheld from, read by id", async () => {
    withheldFrom = ["ga-200", "zephyr", "gone-bot"];
    const view = componentPage();
    await view.findByText("Off for 2 Bots");
    onlyFirstPages();
    expect(idReads.length).toBeGreaterThan(0);
    for (const read of idReads) {
      expect([...read.ids].sort()).toEqual(["ga-200", "gone-bot", "zephyr"]);
      expect(read.scope).toBe("organization");
    }
  });

  test("with every Bot on the first page, says it as it always did", async () => {
    organization = largeOrganization(4);
    withheldFrom = ["ga-001"];
    const view = componentPage();
    await view.findByText(
      `${organization.length - 1} of ${organization.length} Bots`,
    );
  });
});

describe("an app's tool page", () => {
  function toolPage() {
    return draw(
      "/admin/plugins/fernhill-seed-shop/tools/look_up_stock",
      (root) => [
        at(
          root,
          "/admin/plugins/fernhill-seed-shop/tools/look_up_stock",
          () => (
            <PluginToolPage
              pluginKey="fernhill-seed-shop"
              toolName="look_up_stock"
            />
          ),
        ),
      ],
    );
  }

  test("reads a page by name, with a hidden Bot that holds the tool first", async () => {
    organization = [...largeOrganization(), hiddenHelper()];
    const view = toolPage();
    await view.findByText("Hidden Helper");
    await view.findByText("60 people so far. Off for all of these.");
    onlyFirstPages();
    // The shown page and the hidden page, both first pages.
    expect(
      listReads()
        .map((query) => query.get("hidden") ?? "false")
        .sort(),
    ).toEqual(["false", "true"]);
  });

  test("a search finds a holder past the first page, and its switch is on", async () => {
    const view = toolPage();
    const user = userEvent.setup({ document });
    await user.type(
      await view.findByRole("searchbox", { name: "Search Bots" }),
      "general",
    );
    // Only General Assistants match: a page of them, a hundred so far.
    await view.findByText("100 people so far. Off for all of these.");
    expect(listReads().at(-1)?.get("search")).toBe("general");
    fireEvent.click(view.getByRole("button", { name: "Show more" }));
    fireEvent.click(await view.findByRole("button", { name: "Show more" }));
    // Every General Assistant read now: one of them, Person 200's, holds the tool.
    await view.findByText("260 people each have one. On for 1 of 260.");
  });
});

describe("an app's page", () => {
  function appPage() {
    return draw("/admin/plugins/fernhill-seed-shop", (root) => [
      at(root, "/admin/plugins/fernhill-seed-shop", () => (
        <PluginPage pluginKey="fernhill-seed-shop" />
      )),
    ]);
  }

  test("By Bot reads a page at a time, with a hidden holder first, and counts only what it knows", async () => {
    organization = [...largeOrganization(), hiddenHelper()];
    const view = appPage();
    await view.findByText("By Bot");
    await view.findByText("Hidden Helper");
    // Person 200's copy holds a tool, but it is on no page read yet: only these are counted.
    await view.findByText(
      "60 people so far. None of these can call its actions.",
    );
    // The tool's reach, with no total known past one page: who holds it, in a number.
    expect(view.getByText("2 Bots")).toBeTruthy();
    onlyFirstPages();
  });

  test("the grant dialog finds a Bot past the first page by searching, and grants to it", async () => {
    const view = appPage();
    fireEvent.click(await view.findByRole("button", { name: "Grant tools…" }));
    const dialog = await view.findByRole("dialog");
    const user = userEvent.setup({ document });
    await user.type(
      await view.findByRole("searchbox", { name: "Search Bots to grant to" }),
      "zephyr",
    );
    const tick = async (name: string) =>
      user.click(
        (
          await within(dialog).findAllByRole("checkbox", { name })
        )[0] as HTMLElement,
      );
    await tick("Zephyr Ledger");
    // The tool in words, never its stored name `look_up_stock`.
    await tick("Look up stock");
    // Cleared, the search shows the first page again, and the Bot ticked is still named.
    await user.type(
      within(dialog).getByRole("searchbox", {
        name: "Search Bots to grant to",
      }),
      "{Backspace>6/}",
    );
    await within(dialog).findAllByRole("checkbox", { name: "Assistant 00" });
    // Every person's General Assistant on this page says whose it is.
    await within(dialog).findAllByRole("checkbox", {
      name: "General Assistant (Person 000)",
    });
    expect(dialog.textContent).toContain("Grant 1 tool to Zephyr Ledger.");
    fireEvent.click(view.getByRole("button", { name: "Grant" }));
    await waitFor(() =>
      expect(
        paths.some(
          (path) => path.includes("/bots/zephyr/") && !path.includes("?"),
        ),
      ).toBe(true),
    );
    onlyFirstPages();
  });
});

describe("one Bot's page against an app", () => {
  test("reads that Bot alone, by id", async () => {
    const view = draw(
      "/admin/plugins/fernhill-seed-shop/bots/ga-200",
      (root) => [
        at(root, "/admin/plugins/fernhill-seed-shop/bots/ga-200", () => (
          <PluginBotPage agentId="ga-200" pluginKey="fernhill-seed-shop" />
        )),
        at(root, "/admin/plugins"),
        at(root, "/admin/plugins/fernhill-seed-shop"),
      ],
    );
    await view.findByText("General Assistant and Fernhill Seed Shop");
    await view.findByText(/General Assistant is Person 200's/);
    expect(listReads()).toEqual([]);
    expect(idReads).toEqual([{ ids: ["ga-200"], scope: "organization" }]);
  });
});

describe("Skills", () => {
  const triage = (grantedTo: string[]): TodaySkill => ({
    slug: "triage",
    ownerUserId: null,
    title: "Triage the inbox",
    summary: "Sorts new mail by what needs an answer",
    instructions: "Read my unread mail and sort it.",
    grantedTo,
    tools: [],
  });

  test("the list counts who offers each skill from one page, without reading every Bot", async () => {
    skills = [triage(["ga-001", "ga-200", "zephyr"])];
    const view = draw("/admin/skills", (root) => [
      at(root, "/admin/skills", SkillsPage),
      at(root, "/admin/skills/$slug"),
      at(root, "/admin/skills/new"),
    ]);
    await view.findByText("Triage the inbox");
    // More Bots than one page: the total isn't known, so it says how many offer it.
    await view.findByText("3 Bots");
    onlyFirstPages();
  });

  test("with every Bot on one page, the count is of all of them, as it was", async () => {
    organization = largeOrganization(4);
    skills = [triage(["ga-001"])];
    const view = draw("/admin/skills", (root) => [
      at(root, "/admin/skills", SkillsPage),
      at(root, "/admin/skills/$slug"),
      at(root, "/admin/skills/new"),
    ]);
    await view.findByText(`1 of ${organization.length} Bots`);
  });

  test("a skill's page lists its Bots a page at a time, and a search finds one past it", async () => {
    skills = [triage(["zephyr"])];
    const view = draw("/admin/skills/triage", (root) => [
      at(root, "/admin/skills"),
      at(root, "/admin/skills/triage", () => (
        <SkillPage place="admin" slug="triage" />
      )),
    ]);
    await view.findByText("60 people so far. Off for all of these.");
    onlyFirstPages();
    const user = userEvent.setup({ document });
    await user.type(
      view.getByRole("searchbox", { name: "Search Bots" }),
      "zephyr",
    );
    const zephyr = await view.findByRole("switch", {
      name: "Zephyr Ledger, For everyone in the organization offers Triage the inbox",
    });
    expect(zephyr.getAttribute("aria-checked")).toBe("true");
  });
});
