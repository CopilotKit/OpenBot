import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  BotsAddressesOpenHere,
  botsAddress,
  OpenBotsAddress,
  templatesPageSearch,
} from "@/components/bot-settings/bots-address";
import { BotMakerHost } from "@/components/bots/bot-maker-host";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import { PANEL_ADDRESSES } from "@/components/redesign-shell/side-panel/panel-addresses";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import { WorkspaceButton } from "@/components/workspace/workspace";
import { botsPageSearch } from "@/lib/agents/form";
import type { AgentProfile } from "@/lib/agents/queries";
import { closeBotMaker } from "@/lib/bot-maker";
import { queryClient } from "@/query-client";
import { answerBotsList, sentRequest } from "./bots-api";
import { panelViewsLoaded } from "./panel-views";
import { settleReactWork } from "./settle-react-work";

/**
 * EXPLORE BOTS IS A SIDE PANEL IN THE NEW DESIGN, AND EVERY WAY TO TODAY'S BOTS PAGES LANDS THERE.
 *
 * The design has no Bots page: Explore Bots opens in the side panel beside whatever the person is on,
 * from Home's Workspace button, and Templates is a screen of New Bot. Through the real router, the
 * real panel, the real Explore Bots and New Bot, on a stand-in server that lists Bots as the spec
 * says:
 *
 * - Home's Workspace button opens Workspace, and its Explore Bots row opens Explore Bots;
 * - a link inside the app to `/bots` (the search's Explore Bots, a row in Settings, a card in a
 *   conversation) opens Explore Bots over the screen the person is on, named in that screen's
 *   address as any panel is (panel-address.ts), so Back closes it and stays on the screen;
 * - `/bots/templates` and `/bots?new` open New Bot, on Templates or blank, over the screen;
 * - an address opened from outside (a bookmark, an email) opens Home with Explore Bots over it, and
 *   the address becomes Home's with the panel in it, so a reload opens it again.
 *
 * The panel is the real frame's, with every panel's address (`PANEL_ADDRESSES`).
 */

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
  // Drawn in the new design, as RedesignFrame marks the page.
  document.documentElement.setAttribute("data-redesign", "");
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  closeBotMaker();
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  id: "growth",
  name: "Growth Analyst",
  title: "",
  roleDescription: "Signups, activation and retention",
  instructions: "Compare equal periods.",
  avatarSeed: "g",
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
};

/** The server: the new design on, and the person's one Bot. */
function serving() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = sentRequest(input, init).path.split("?")[0];
    if (path === "/api/v2/organizations/default/deployment")
      return Response.json({
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        partialBotChanges: true,
        redesign: true,
      });
    const listed = answerBotsList(input, init, { visible: [BOT] });
    if (listed) return listed;
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
}

/**
 * The new design's frame as RedesignFrame draws it (the side panel, New Bot and the Bots addresses
 * opening here), Home with its Workspace button, and the routes the Bots pages' addresses take, as their route
 * files draw them in the new design. The panel views the frame warms have loaded first, as on a
 * person's page, since an address can open a panel as the frame draws (./panel-views.ts).
 */
async function draw(at: string) {
  await panelViewsLoaded();
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider addresses={PANEL_ADDRESSES}>
          <main>
            <Outlet />
          </main>
          <SidePanelHost />
          <BotMakerHost />
          <BotsAddressesOpenHere />
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    // Home's head draws Workspace, as routes/_authed/_app/index.tsx does.
    component: () => (
      <>
        <WorkspaceButton />
        <h1>Home</h1>
      </>
    ),
  });
  const inbox = createRoute({
    getParentRoute: () => root,
    path: "/inbox",
    component: () => (
      <>
        <h1>Inbox</h1>
        <Link to="/bots">See every Bot</Link>
        <Link search={{ new: true }} to="/bots">
          Make a Bot
        </Link>
        <Link search={{ q: "status" }} to="/bots/templates">
          Templates for status
        </Link>
      </>
    ),
  });
  const bots = createRoute({
    getParentRoute: () => root,
    path: "/bots",
    validateSearch: botsPageSearch,
    component: function BotsAddressHere() {
      const search = bots.useSearch();
      return (
        <OpenBotsAddress
          address={botsAddress("/bots", search) ?? { kind: "explore" }}
        />
      );
    },
  });
  const templates = createRoute({
    getParentRoute: () => root,
    path: "/bots/templates",
    validateSearch: templatesPageSearch,
    component: function TemplatesAddressHere() {
      const search = templates.useSearch();
      return (
        <OpenBotsAddress
          address={
            botsAddress("/bots/templates", search) ?? { kind: "explore" }
          }
        />
      );
    },
  });
  const history = createMemoryHistory({ initialEntries: [at] });
  const router = createRouter({
    history,
    routeTree: root.addChildren([home, inbox, bots, templates]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router, history };
}

test("Home's Workspace button opens Workspace, and its Explore Bots row opens Explore Bots in the panel", async () => {
  serving();
  const user = userEvent.setup({ document });
  const { view, router } = await draw("/");
  await view.findByRole("heading", { name: "Home" });

  await user.click(await view.findByRole("button", { name: "Workspace" }));
  const workspace = await view.findByRole("complementary", {
    name: "Workspace",
  });
  // Its rows, in the design's three groups, each opening what already exists.
  const rows = within(workspace).getByRole("navigation", { name: "Workspace" });
  expect(
    [...rows.querySelectorAll(".workspace-group")].map((group) =>
      [...group.querySelectorAll(".bot-settings-row b")].map(
        (b) => b.textContent,
      ),
    ),
  ).toEqual([
    ["Inbox", "Routines"],
    ["Explore Bots", "Artifacts", "Skills", "Connectors"],
    ["Billing", "Global settings"],
  ]);
  expect(
    within(rows).getByRole("link", { name: /Inbox/ }).getAttribute("href"),
  ).toBe("/inbox");
  // The design hides the button while a panel is open.
  expect(view.queryByRole("button", { name: "Workspace" })).toBeNull();

  await user.click(within(rows).getByRole("button", { name: /Explore Bots/ }));
  const explore = await view.findByRole("complementary", {
    name: "Explore Bots",
  });
  await within(explore).findByText("Growth Analyst");
  // New Bot is at its head, as the design's + is.
  expect(within(explore).getByRole("button", { name: "New Bot" })).toBeTruthy();
  // Back returns to Workspace.
  await user.click(within(explore).getByRole("button", { name: /^Back/ }));
  await view.findByRole("complementary", { name: "Workspace" });
  expect(router.state.location.pathname).toBe("/");
});

test("a link inside the app to the Bots page opens Explore Bots over the screen the person is on", async () => {
  serving();
  const user = userEvent.setup({ document });
  const { view, router, history } = await draw("/inbox");
  await view.findByRole("heading", { name: "Inbox" });

  await user.click(view.getByRole("link", { name: "See every Bot" }));
  const explore = await view.findByRole("complementary", {
    name: "Explore Bots",
  });
  await within(explore).findByText("Growth Analyst");
  // The screen stays, its address naming the panel as any open panel's does.
  expect(view.getByRole("heading", { name: "Inbox" })).toBeTruthy();
  expect(router.state.location.pathname).toBe("/inbox");
  await waitFor(() =>
    expect(router.state.location.search as Record<string, unknown>).toEqual({
      panel: "explore-bots",
    }),
  );

  // Back closes it and leaves the person on the Inbox.
  history.back();
  await waitFor(() =>
    expect(
      view.queryByRole("complementary", { name: "Explore Bots" }),
    ).toBeNull(),
  );
  expect(router.state.location.pathname).toBe("/inbox");

  // The Bots page's ?new opens New Bot over the screen, as the design's + does.
  await user.click(view.getByRole("link", { name: "Make a Bot" }));
  await view.findByRole("heading", { name: "New Bot" });
  expect(router.state.location.pathname).toBe("/inbox");
});

test("a link to the Templates page opens New Bot on Browse templates, with what was searched", async () => {
  serving();
  const user = userEvent.setup({ document });
  const { view, router } = await draw("/inbox");
  await view.findByRole("heading", { name: "Inbox" });

  await user.click(view.getByRole("link", { name: "Templates for status" }));
  await view.findByRole("heading", { name: "Browse templates" });
  const search = view.getByRole("searchbox", { name: "Search templates" });
  expect((search as HTMLInputElement).value).toBe("status");
  expect(router.state.location.pathname).toBe("/inbox");
});

test("the Bots page's address opened from outside opens Home with Explore Bots over it", async () => {
  serving();
  const { view, router } = await draw("/bots");

  const explore = await view.findByRole("complementary", {
    name: "Explore Bots",
  });
  await within(explore).findByText("Growth Analyst");
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(router.state.location.search as Record<string, unknown>).toEqual({
    panel: "explore-bots",
  });
  expect(view.getByRole("heading", { name: "Home" })).toBeTruthy();
});
