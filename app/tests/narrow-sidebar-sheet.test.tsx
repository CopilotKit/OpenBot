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
  createRouter,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { PluginsNavigation } from "@/components/plugins/plugins-navigation";
import { TeamFeaturesDialog } from "@/components/edition/team-features-dialog";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { NewOrganizationDialog } from "@/components/organizations/new-organization-dialog";
import { SidebarProvider } from "@/components/ui/sidebar";
import { agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { type ChannelSummary, channelKeys } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { organizationKeys } from "@/lib/organizations/queries";
import { SectionProvider } from "@/lib/sections";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import {
  chooseInSubmenu,
  ORGANIZATION_ROW,
  openAccountSubmenu,
} from "./account-menu";
import { settleReactWork } from "./settle-react-work";

/*
 * In a narrow window (under 768px) the sidebar is a sheet over the page. Picking a conversation in
 * it opened that conversation behind the sheet, and the sheet stayed open until the person clicked
 * outside it, so it looked as if nothing had happened. Every way out of the sheet to a page closes
 * it; typing in its search field or opening its menus keeps it open.
 */

class OfflineWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  onclose = null;
  onerror = null;
  onmessage = null;
  onopen = null;
  close() {}
  send() {}
}

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
const clients: QueryClient[] = [];

beforeAll(() => {
  // The width of the Windows window this was found in.
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 520,
    height: 840,
    // The business dialog's booking calendar keeps its address but never fetches it.
    settings: { navigation: { disableChildFrameNavigation: true } },
  });
  globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;
});
beforeEach(() => {
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "not served" }, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

function conversation(id: string, summary: string): ChannelSummary {
  return {
    id,
    name: "Personal Assistant",
    agentIds: ["assistant"],
    threadId: id,
    active: true,
    lastMessageAt: "2026-11-08T14:00:00Z",
    summary,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-11-08T13:00:00Z",
    pinned: false,
    lastReadAt: "2026-11-08T14:00:00Z",
  };
}

function PluginsTestPage() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  if (pathname === "/skills") return <PluginsNavigation active="skills" />;
  if (pathname === "/connections") return <PluginsNavigation active="apps" />;
  return null;
}

function renderNarrowApp(
  start = "/channel/models",
  /** A team's OpenBot, for somebody in two organizations who may create another. */
  { severalOrganizations = false } = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(queryClient);
  // The personal edition, as on the Windows install: OpenBot for Business sits in the account menu.
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "personal",
  });
  if (severalOrganizations) {
    queryClient.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
    });
    queryClient.setQueryData(organizationKeys.mine(), {
      organizations: [
        {
          id: "default",
          slug: "default",
          name: "Acme",
          role: "admin",
          active: true,
        },
        {
          id: "research",
          slug: "research",
          name: "Acme Research",
          role: "member",
          active: false,
        },
      ],
      canCreate: true,
      currentId: "default",
    });
  }
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "dana",
    name: "Dana Fresh",
    email: "dana@example.com",
    role: "admin",
    onboarding: null,
  });
  queryClient.setQueryData(userPreferencesQueryOptions("dana").queryKey, {
    messageListEmphasis: "thread",
    selfHostBannerDismissed: true,
    dismissedNotices: [],
    narration: null,
    skin: "openbot",
    proactive: "on",
  });
  queryClient.setQueryData(agentKeys.list(false), []);
  queryClient.setQueryDefaults(botLifecycleKeys.attention, {
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: false,
  });
  queryClient.setQueryData(botLifecycleKeys.attention, {
    bots: [],
    lastPingId: null,
  });
  queryClient.setQueryData(channelKeys.list(), {
    pages: [
      {
        channels: [
          conversation("models", "AI Model and Agent Framework"),
          conversation("hn", "Hacker News Top Stories"),
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <SectionProvider>
          <SidebarProvider>
            <AppSidebar />
            <PluginsTestPage />
            {/* The page's own Show sidebar button, which is how a narrow window opens the sheet. */}
            <SidebarToggle />
            <TeamFeaturesDialog />
            <NewOrganizationDialog />
          </SidebarProvider>
        </SectionProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: [start] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  return {
    view,
    user,
    router,
    /** Opens the sheet as a person does, and answers with it. */
    async openSheet() {
      await user.click(
        await view.findByRole("button", { name: "Show sidebar" }),
      );
      return view.findByRole("dialog", { name: "Sidebar" });
    },
    async sheetCloses() {
      // `hidden`, because a dialog opened over the sheet hides it from the accessibility tree
      // without closing it.
      await waitFor(() =>
        expect(
          view.queryByRole("dialog", { name: "Sidebar", hidden: true }),
        ).toBeNull(),
      );
    },
  };
}

test.each([
  ["a conversation", "link", /Hacker News Top Stories/, "/channel/hn"],
  [
    "the conversation already open",
    "link",
    /AI Model and Agent Framework/,
    "/channel/models",
  ],
  ["Plugins", "link", /^Plugins$/, "/connections"],
  ["New conversation", "button", /^New conversation$/, "/channel/new"],
] as const)(
  "picking %s in the narrow sheet closes it and opens the page",
  async (_label, role, name, path) => {
    const app = renderNarrowApp();
    const sheet = await app.openSheet();
    await app.user.click(await within(sheet).findByRole(role, { name }));
    await app.sheetCloses();
    expect(app.router.state.location.pathname).toBe(path);
  },
);

/*
 * Bots opens the Bots page, as every page the sheet opens does, and the sheet closes on it. Opened
 * again, the sheet is on the Bots panel, so the quick list is still a press away.
 */
test("Plugins opens Connectors and stays current when switching to Skills", async () => {
  const app = renderNarrowApp();
  const sheet = await app.openSheet();
  await app.user.click(
    await within(sheet).findByRole("link", { name: "Plugins" }),
  );
  await app.sheetCloses();
  expect(app.router.state.location.pathname).toBe("/connections");
  const tabs = app.view.getByRole("navigation", { name: "Plugins" });
  expect(
    within(tabs)
      .getByRole("tab", { name: "Connectors" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  await app.user.click(within(tabs).getByRole("tab", { name: "Skills" }));
  expect(app.router.state.location.pathname).toBe("/skills");
  expect(
    within(tabs)
      .getByRole("tab", { name: "Skills" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  const again = await app.openSheet();
  expect(
    within(again)
      .getByRole("link", { name: "Plugins" })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(within(again).queryByRole("link", { name: "Skills" })).toBeNull();
  expect(within(again).queryByRole("link", { name: "Connectors" })).toBeNull();
});

test("picking Bots in the narrow sheet closes it on the Bots page, and the sheet opens again on the Bots panel", async () => {
  const app = renderNarrowApp();
  const sheet = await app.openSheet();
  await app.user.click(within(sheet).getByRole("link", { name: /^Bots/ }));
  await app.sheetCloses();
  expect(app.router.state.location.pathname).toBe("/bots");
  const again = await app.openSheet();
  expect(
    await within(again).findByRole("heading", { level: 2, name: "Bots" }),
  ).toBeTruthy();
});

test("picking Chats in the narrow sheet shows the Conversations panel there and leaves the sheet open", async () => {
  const app = renderNarrowApp();
  const sheet = await app.openSheet();
  await app.user.click(within(sheet).getByRole("link", { name: /^Bots/ }));
  await app.sheetCloses();
  const again = await app.openSheet();
  await app.user.click(within(again).getByRole("button", { name: "Chats" }));
  expect(
    await within(again).findByRole("heading", {
      level: 2,
      name: "Conversations",
    }),
  ).toBeTruthy();
  expect(app.view.getByRole("dialog", { name: "Sidebar" })).toBeTruthy();
  expect(app.router.state.location.pathname).toBe("/bots");
});

test("the Settings rail link closes the narrow drawer and opens Settings", async () => {
  const app = renderNarrowApp();
  const sheet = await app.openSheet();
  const settings = within(sheet).getByRole("link", { name: "Settings" });
  expect(settings.textContent?.trim()).toBe("");
  await app.user.click(settings);
  await app.sheetCloses();
  expect(app.router.state.location.pathname).toBe("/settings");
});

test("OpenBot for Business in the account menu closes the sheet and opens its dialog", async () => {
  const app = renderNarrowApp();
  const sheet = await app.openSheet();
  await app.user.click(
    within(sheet).getByRole("button", { name: /Dana Fresh/ }),
  );
  const menu = await app.view.findByRole("menu");
  await app.user.click(
    within(menu).getByRole("menuitem", { name: "OpenBot for Business" }),
  );
  await app.sheetCloses();
  await app.view.findByRole("dialog", { name: "OpenBot for Business" });
  expect(app.router.state.location.pathname).toBe("/channel/models");
});

test("New organization in the account menu closes the sheet and opens its dialog", async () => {
  const app = renderNarrowApp("/channel/models", {
    severalOrganizations: true,
  });
  const sheet = await app.openSheet();
  // The organization being worked in is under the person's name, cut short if it has to be.
  const account = within(sheet).getByRole("button", { name: /Dana Fresh/ });
  expect(account.textContent).toContain("Acme");
  await app.user.click(account);
  const menu = await app.view.findByRole("menu");
  const switcher = await openAccountSubmenu(
    app.view,
    app.user,
    menu,
    ORGANIZATION_ROW,
  );
  expect(
    within(switcher)
      .getAllByRole("menuitemradio")
      .map((choice) => choice.textContent),
  ).toEqual(["Acme", "Acme Research"]);
  await chooseInSubmenu(
    app.user,
    within(switcher).getByRole("menuitem", { name: "New organization" }),
  );
  await app.sheetCloses();
  const dialog = await app.view.findByRole("dialog", {
    name: "New organization",
  });
  expect(within(dialog).getByLabelText("Name")).toBeTruthy();
  expect(app.router.state.location.pathname).toBe("/channel/models");
});

test("searching the sheet keeps it open", async () => {
  const app = renderNarrowApp();
  const sheet = await app.openSheet();
  await app.user.type(
    within(sheet).getByRole("searchbox", { name: "Search conversations" }),
    "hacker",
  );
  expect(app.view.getByRole("dialog", { name: "Sidebar" })).toBeTruthy();
  expect(
    within(sheet).getByRole("searchbox", { name: "Search conversations" }),
  ).toHaveProperty("value", "hacker");
  expect(app.router.state.location.pathname).toBe("/channel/models");
});
