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
import type { ReactNode } from "react";
import {
  BotsAddressesOpenHere,
  OpensInNewDesign,
} from "@/components/bot-settings/bots-address";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import { PANEL_ADDRESSES } from "@/components/redesign-shell/side-panel/panel-addresses";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import { RoutinesHome } from "@/components/routines/routines-home";
import type { AgentProfile } from "@/lib/agents/queries";
import { queryClient } from "@/query-client";
import { answerBotsList, sentRequest } from "./bots-api";
import { panelViewsLoaded } from "./panel-views";
import { answerScheduleLists, routineRunsPath } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/**
 * TODAY'S ROUTINES PAGES OPEN IN THE NEW DESIGN'S SIDE PANEL, AND KEEP EVERY CONTROL.
 *
 * The design has no Routines page: "Routines for all Bots" is a side panel beside whatever the
 * person is on. Through the real router, the real panel and its real views, on a stand-in server that
 * answers routines, goals, check-ins and Bots as the spec says:
 *
 * - a link inside the app to `/routines` opens Routines for all Bots over the screen the person is
 *   on, with the Routines page's controls (the sentence box, its examples while there is nothing
 *   listed, the proactivity rows); the screen's address names the panel, as any panel's does
 *   (panel-address.ts), so Back closes it and leaves the person on that screen;
 * - a link to a routine's page opens its view in the panel, where its switch, Run now and Edit are;
 * - `/routines/new` opens New routine over the panel, for the Bot the address names;
 * - an address opened from outside (a bookmark, an email) opens Home with it over Home, the address
 *   Home's with the panel in it, so a reload opens it again;
 * - where the new design isn't offered, `/routines` is today's page, as always.
 *
 * The frame is the real one's: the side panel with every panel's address (`PANEL_ADDRESSES`).
 */

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
});

const originalFetch = globalThis.fetch;
afterEach(async () => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  document.documentElement.removeAttribute("data-redesign");
  await settleReactWork();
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

/** A routine, as listRoutines answers it. */
const ROUTINE = {
  id: "rt_signups",
  botId: BOT.id,
  title: "Weekly signups",
  schedule: "Every Monday at 9:00 AM",
  cron: "0 9 * * 1",
  timezone: "America/Los_Angeles",
  instruction: "Summarize last week's signups",
  conversation: {
    id: "conv_rt_signups",
    name: "Weekly signups",
    title: "Weekly signups",
    gone: false,
    started: true,
  },
  enabled: true,
  nextRunAt: "2027-01-04T17:00:00.000Z",
  lastRun: null,
  goalId: null,
  createdAt: "2026-12-01T17:00:00.000Z",
};

/** A proactive check of the Bot's, as listCheckIns answers it. */
const CHECK_IN = {
  id: "check_growth",
  botId: BOT.id,
  conversationId: "own_growth",
  subject: "",
  focus: "New signups",
  sourceLink: null,
  enabled: true,
  intervalMinutes: 240,
  followsChiefOfStaff: false,
  nextRunAt: "2027-01-01T20:00:00.000Z",
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  lastRun: null,
  createdAt: "2026-12-01T17:00:00.000Z",
  updatedAt: "2026-12-01T17:00:00.000Z",
};

/** The server: the new design on or off, the person's Bots (and those they hid), and routines. */
function serving({
  redesign = true,
  routines = [ROUTINE],
  hidden = [],
}: {
  redesign?: boolean;
  routines?: readonly unknown[];
  hidden?: readonly unknown[];
} = {}) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = sentRequest(input, init).path.split("?")[0];
    if (path === "/api/v2/organizations/default/deployment")
      return Response.json({
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        partialBotChanges: true,
        redesign,
      });
    const listed = answerBotsList(input, init, { visible: [BOT], hidden });
    if (listed) return listed;
    if (path === routineRunsPath(ROUTINE.id))
      return Response.json({ runs: [], nextCursor: null });
    const lists = answerScheduleLists(input, init, {
      routines,
      checkIns: [CHECK_IN],
    });
    if (lists) return lists;
    // The person has no coordinator of their own, as the server answers then. The routines list
    // waits on this read to know which Bot is the coordinator (lib/chief-of-staff/coordinator.ts).
    if (path === "/api/v2/organizations/default/people/me/chief-of-staff")
      return Response.json({ chiefOfStaff: null, off: null });
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
}

/**
 * The new design's frame as RedesignFrame draws it (the side panel, and today's addresses opening
 * here), Home, an Inbox with links to today's Routines pages, and those pages' routes. The panel
 * views the frame warms have loaded first, as on a person's page, since an address can open a panel
 * as the frame draws (./panel-views.ts).
 */
async function draw(at: string, { frame = true }: { frame?: boolean } = {}) {
  await panelViewsLoaded();
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider addresses={PANEL_ADDRESSES}>
          <main>
            <Outlet />
          </main>
          {frame ? (
            <>
              <SidePanelHost />
              <BotsAddressesOpenHere />
            </>
          ) : null}
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <h1>Home</h1>,
  });
  const inbox = createRoute({
    getParentRoute: () => root,
    path: "/inbox",
    component: () => (
      <>
        <h1>Inbox</h1>
        <Link to="/routines">Open Routines</Link>
        <Link
          params={{ routineId: ROUTINE.id }}
          to="/routines/schedules/$routineId"
        >
          Open the routine
        </Link>
        <Link to="/routines/new" search={{ agentId: BOT.id }}>
          Make a routine
        </Link>
      </>
    ),
  });
  // Today's Routines pages, each as its route file draws it: today's page, inside OpensInNewDesign.
  const page = (path: string, today: ReactNode) =>
    createRoute({
      getParentRoute: () => root,
      path,
      component: () => <OpensInNewDesign>{today}</OpensInNewDesign>,
    });
  const routes = [
    home,
    inbox,
    page("/routines", <RoutinesHome />),
    page("/routines/new", <h1>New routine page</h1>),
    page("/routines/schedules/$routineId", <h1>Routine page</h1>),
    page("/routines/schedules/$routineId/edit", <h1>Edit routine page</h1>),
    page("/routines/goals/$goalId", <h1>Goal page</h1>),
    page("/routines/check-ins/$checkInId", <h1>Check-in page</h1>),
  ];
  const history = createMemoryHistory({ initialEntries: [at] });
  const router = createRouter({
    history,
    routeTree: root.addChildren(routes),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router, history };
}

test("a link inside the app to Routines opens Routines for all Bots over the screen, with the page's controls", async () => {
  serving({ routines: [] });
  document.documentElement.setAttribute("data-redesign", "");
  const user = userEvent.setup({ document });
  const { view, router, history } = await draw("/inbox");
  await view.findByRole("heading", { name: "Inbox" });

  await user.click(view.getByRole("link", { name: "Open Routines" }));
  const panel = await view.findByRole("complementary", { name: "Routines" });
  // The Routines page's sentence box, and, with nothing listed, its examples, each a button.
  expect(await within(panel).findByRole("textbox")).toBeTruthy();
  const examples = await within(panel).findAllByRole("button", {
    name: /^Every weekday at 9|^Every Friday at 4|^Keep an eye on my inbox/,
  });
  expect(examples).toHaveLength(3);
  // The proactive Bot's row, which opens its Proactivity.
  await within(panel).findByRole("link", { name: /Growth Analyst/ });

  // The screen stays, its address naming the panel.
  expect(view.getByRole("heading", { name: "Inbox" })).toBeTruthy();
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ panel: "routines" }),
  );
  expect(router.state.location.pathname).toBe("/inbox");

  // Back closes the panel and leaves the person on the Inbox.
  history.back();
  await waitFor(() =>
    expect(view.queryByRole("complementary", { name: "Routines" })).toBeNull(),
  );
  expect(router.state.location.pathname).toBe("/inbox");
  expect(view.getByRole("heading", { name: "Inbox" })).toBeTruthy();
});

test("a routine's row and a link to its page open its view in the panel, with its switch, Run now and Edit", async () => {
  serving();
  document.documentElement.setAttribute("data-redesign", "");
  const user = userEvent.setup({ document });
  const { view, router } = await draw("/inbox");
  await view.findByRole("heading", { name: "Inbox" });

  // Listed under its Bot in Routines for all Bots, and its row opens it.
  await user.click(view.getByRole("link", { name: "Open Routines" }));
  const all = await view.findByRole("complementary", { name: "Routines" });
  await user.click(
    await within(all).findByRole("button", { name: /Weekly signups/ }),
  );
  let routine = await view.findByRole("complementary", { name: "Routine" });
  await within(routine).findByRole("heading", { name: "Weekly signups" });
  // Back returns to Routines for all Bots.
  await user.click(within(routine).getByRole("button", { name: /^Back/ }));
  await view.findByRole("complementary", { name: "Routines" });

  // A link to the routine's page (a card in a conversation, the box's Open) opens the same view.
  await user.click(view.getByRole("link", { name: "Open the routine" }));
  routine = await view.findByRole("complementary", { name: "Routine" });
  await within(routine).findByRole("heading", { name: "Weekly signups" });
  expect(
    within(routine).getByRole("switch", { name: "Routine on" }),
  ).toBeTruthy();
  expect(within(routine).getByRole("button", { name: "Run now" })).toBeTruthy();
  expect(within(routine).getByRole("button", { name: /Edit/ })).toBeTruthy();
  expect(router.state.location.pathname).toBe("/inbox");
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({
      panel: "plan-record",
      panelView: "routine",
      panelItem: ROUTINE.id,
    }),
  );
});

test("a link to New routine opens its form over Routines for all Bots, for the Bot it names", async () => {
  serving();
  document.documentElement.setAttribute("data-redesign", "");
  const user = userEvent.setup({ document });
  const { view, router } = await draw("/inbox");
  await view.findByRole("heading", { name: "Inbox" });

  await user.click(view.getByRole("link", { name: "Make a routine" }));
  const dialog = await view.findByRole("dialog");
  // The New routine form, with Create and Cancel.
  expect(within(dialog).getByRole("button", { name: /^Create/ })).toBeTruthy();
  // Over Routines for all Bots, which the open dialog hides from the reader until it closes.
  expect(
    document.querySelector('#side-panel[data-panel="routines"]'),
  ).not.toBeNull();
  expect(router.state.location.pathname).toBe("/inbox");

  // Cancel closes it, and leaves Routines for all Bots open.
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  await view.findByRole("complementary", { name: "Routines" });
});

test("a routine's Edit address opened from outside opens Home, the routine's view and its Edit form", async () => {
  serving();
  document.documentElement.setAttribute("data-redesign", "");
  const { view, router } = await draw(`/routines/schedules/${ROUTINE.id}/edit`);

  const dialog = await view.findByRole("dialog");
  expect(within(dialog).getByRole("button", { name: /^Save/ })).toBeTruthy();
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(
    view.getByRole("heading", { name: "Home", hidden: true }),
  ).toBeTruthy();
  expect(view.queryByRole("heading", { name: "Edit routine page" })).toBeNull();
  expect(
    document.querySelector('#side-panel[data-panel="plan-record"]'),
  ).not.toBeNull();
});

/**
 * Each old address opened from outside, then the address it became opened again, as a reload
 * does: the same panel both times, over Home.
 */
async function opensFromOutside(address: string, panel: string) {
  serving();
  document.documentElement.setAttribute("data-redesign", "");
  const first = await draw(address);
  await first.view.findByRole("complementary", { name: panel });
  await waitFor(() =>
    expect(first.router.state.location.search).toHaveProperty("panel"),
  );
  expect(first.router.state.location.pathname).toBe("/");
  expect(first.view.getByRole("heading", { name: "Home" })).toBeTruthy();
  const became = first.router.state.location.href;
  cleanup();
  queryClient.clear();

  serving();
  const reloaded = await draw(became);
  await reloaded.view.findByRole("complementary", { name: panel });
  expect(reloaded.router.state.location.href).toBe(became);
  cleanup();
  queryClient.clear();
}

test("Routines and its old addresses opened from outside open Home with the panel over it, and a reload keeps it", async () => {
  await opensFromOutside("/routines", "Routines");
  await opensFromOutside("/routines/check-ins/gone", "Routines");
  await opensFromOutside(`/routines/schedules/${ROUTINE.id}`, "Routine");
});

test("a proactive check's address opens the check's own page over its Bot's Proactivity in the panel", async () => {
  serving();
  document.documentElement.setAttribute("data-redesign", "");
  const { view, router } = await draw(`/routines/check-ins/${CHECK_IN.id}`);
  await view.findByRole("complementary", { name: "Proactive check" });
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({
      panel: "proactivity",
      panelBot: BOT.id,
      panelView: "focus",
      panelItem: CHECK_IN.id,
    }),
  );
  expect(router.state.location.pathname).toBe("/");
});

test("a routine of a Bot the person hid is listed under that Bot's name, and one they can't see under A Bot", async () => {
  const sales = { ...BOT, id: "sales", name: "Sales Desk", hidden: true };
  serving({
    hidden: [sales],
    routines: [
      { ...ROUTINE, id: "rt_pipeline", botId: sales.id, title: "Pipeline" },
      { ...ROUTINE, id: "rt_unknown", botId: "gone", title: "Old digest" },
    ],
  });
  document.documentElement.setAttribute("data-redesign", "");
  const { view } = await draw("/routines");
  const panel = await view.findByRole("complementary", { name: "Routines" });
  const hid = await within(panel).findByRole("region", { name: /Sales Desk/ });
  await within(hid).findByText("Pipeline");
  const unseen = await within(panel).findByRole("region", { name: /A Bot/ });
  await within(unseen).findByText("Old digest");
});

test("where the new design isn't offered, Routines is today's page", async () => {
  serving({ redesign: false });
  const { view, router } = await draw("/routines", { frame: false });
  await view.findByRole("heading", { level: 1 });
  await within(view.container).findByRole("link", { name: "Growth Analyst" });
  expect(view.queryByRole("complementary")).toBeNull();
  expect(router.state.location.pathname).toBe("/routines");
});
