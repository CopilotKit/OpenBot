import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  coordinatorBotIds,
  listedBots,
  showsBot,
} from "@openbot/shared/coordinator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { BotRoster } from "@/components/bots/bot-roster";
import { ChecksAcrossBotsPage } from "@/components/checks-across-bots/checks-page";
import { useRailModel } from "@/components/redesign-shell/bot-rail/rail-model";
import { ByBotSection } from "@/components/settings/by-bot-section";
import { authKeys } from "@/lib/auth/queries";
import { chiefOfStaffKeys } from "@/lib/chief-of-staff/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { arranged } from "@/lib/sidebar-layout/rail-order";
import { queryClient } from "@/query-client";
import { PREFERENCES_PATH, preferencesResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotAttention, answerBotsList } from "./bots-api";
import { CHECK_IN_ITEMS_PATH, CHECK_INS_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

// It reads a directory tree: 5x its slowest test, at least 15 s, not bun's default 5 s (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * In the new design the Chief of Staff is not a Bot: its work is Checks across Bots, a background
 * check set in Settings → Notifications, whose results land in the Inbox. So:
 *
 * - no list of Bots shows its Bot (the rail, the phone's list and Explore Bots in Bot settings read
 *   `useRailModel`; the Bots page reads `BotRoster`; Memory's and Skills' By Bot read
 *   `ByBotSection`), while today's design lists it as before;
 * - the setting has the design's parts and no Bot in it: no "which Bot runs these checks", nothing
 *   that opens the Bot;
 * - it is offered for set-up only inside that setting, never on Home or in the Inbox.
 *
 * Drawn in the app's own components against a stand-in for the API, in the server's own shapes.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(async () => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const profile = (id: string, name: string) => ({
  id,
  name,
  title: `${name} helps`,
  avatarSeed: `${id}-seed`,
  mine: true,
  systemOwned: false,
  canManage: true,
  hidden: false,
  pinned: false,
});
const SALES = profile("sales", "Sales");
const COS = profile("cos", "Chief of Staff");
const SUPPORT = profile("support", "Support");

/** The person's coordinator, as getChiefOfStaff answers it: one that can choose its Bot. */
const STATE = {
  botId: "cos",
  name: "Chief of Staff",
  conversationId: "conv_cos",
  checkInId: "chk_cos",
  createdAt: ago(3000),
  lastRun: null,
  nextSweepAt: new Date(Date.now() + 3_600_000).toISOString(),
  intervalMinutes: 60,
  covered: 2,
  apps: 2,
  paused: false,
  hasLooked: true,
  builtIn: true,
};

/** This week's usage, which names the coordinator's Bot when it looked. */
const usage = (looked: boolean) => ({
  looksPerDay: 24,
  timeZone: "Europe/London",
  today: {
    from: ago(600),
    to: ago(0),
    looks: 0,
    checkedNotWoken: 0,
    byBot: [],
    byWake: [],
  },
  week: {
    from: ago(7 * 1440),
    to: ago(0),
    looks: looked ? 3 : 0,
    checkedNotWoken: 0,
    byBot: looked
      ? [
          {
            bot: { id: "cos", name: "Chief of Staff", avatarSeed: "cos-seed" },
            chiefOfStaff: true,
            looks: 3,
            inRounds: 0,
            runNow: 0,
            skipped: 0,
            allowanceUsed: 3,
          },
        ]
      : [],
    byWake: [],
  },
});

/** Every request, as `METHOD path`, so a test can say what was never asked. */
const asked: string[] = [];

function serving({
  redesign,
  looked = true,
  paused = false,
}: {
  redesign: boolean;
  looked?: boolean;
  paused?: boolean;
}) {
  asked.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input);
    asked.push(`${init?.method ?? "GET"} ${path}`);
    if (path.endsWith("/deployment"))
      return Response.json({
        edition: "team",
        api: ["v2"],
        redesign,
        personalOrder: true,
      });
    const bots = answerBotsList(input, init, {
      visible: [SALES, COS, SUPPORT],
    });
    if (bots) return bots;
    const attention = answerBotAttention(input, init, { bots: [] });
    if (attention) return attention;
    if (path.endsWith("/bot-order"))
      return Response.json({
        entries: [SALES, COS, SUPPORT].map((bot) => ({
          kind: "bot",
          bot: { botId: bot.id, pinned: false, placed: true },
        })),
      });
    if (path === PREFERENCES_PATH)
      return preferencesResponse({ preferences: { proactive: "on" } });
    if (path === CHECK_INS_PATH)
      return Response.json({ checkIns: [], allowed: true, nextCursor: null });
    if (path === CHECK_IN_ITEMS_PATH)
      return Response.json({ checkInItems: [], nextCursor: null });
    if (path.endsWith("/people/me/proactivity/usage"))
      return Response.json(usage(looked));
    if (path.endsWith("/people/me/proactivity/activity"))
      return Response.json({ looks: [], nextCursor: null });
    if (path.endsWith("/people/me/morning-brief"))
      return Response.json({
        enabled: true,
        time: "08:00",
        timeZone: "Europe/London",
        weekdays: [1, 2, 3, 4, 5],
        nextAt: ago(-600),
        lastAt: null,
        lastBriefId: null,
      });
    // A read that makes nothing, as the server answers it (the backend's "Reading the Chief of
    // Staff makes nothing"): the one the person has, paused or not.
    if (path.endsWith("/people/me/chief-of-staff"))
      return Response.json({ chiefOfStaff: { ...STATE, paused }, off: null });
    if (path.endsWith("/check-ins/chk_cos/event-wake-ups"))
      return Response.json({ eventWakeUps: [], nextCursor: null });
    if (path.endsWith("/chief-of-staff/coverage"))
      return Response.json({
        coverage: [SALES, SUPPORT].map((bot) => ({
          botId: bot.id,
          name: bot.name,
          owned: true,
          lastUsedAt: ago(60),
          enabled: true,
          route: "reports",
          proactive: true,
          paused: false,
        })),
        nextCursor: null,
      });
    if (path.endsWith("/conversations"))
      return Response.json({ conversations: [], nextCursor: null });
    return (
      approvalInboxResponse(input) ??
      Response.json({ detail: "Not found." }, { status: 404 })
    );
  }) as unknown as typeof fetch;
}

/** The rail's Bots, in its order: what the rail, the phone's list and Explore Bots draw. */
function RailIds() {
  const model = useRailModel();
  return <output data-rail="">{arranged(model.order).join(",")}</output>;
}

function draw(page: () => React.ReactNode) {
  setCurrentOrganization("default");
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "alice",
    email: "alice@example.com",
    name: "Alice",
    role: "user",
  });
  const rootRoute = createRootRoute({ component: Outlet });
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: page,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the new design's rail, Explore Bots and Bots page never list the Chief of Staff's Bot", async () => {
  serving({ redesign: true });
  const view = draw(() => (
    <>
      <RailIds />
      <BotRoster />
    </>
  ));
  // Its state, read without making one: the rail and the Bots page show the person's other Bots,
  // and never it.
  await waitFor(() =>
    expect(view.container.querySelector("[data-rail]")?.textContent).toBe(
      "sales,support",
    ),
  );
  expect(await view.findByText("Sales")).toBeTruthy();
  expect(view.queryByText("Chief of Staff")).toBeNull();
});

test("the new design's By Bot, on Memory and Skills, never lists the Chief of Staff's Bot", async () => {
  serving({ redesign: true });
  const view = draw(() => (
    <ByBotSection
      count={() => 0}
      link={(bot) => ({
        to: "/bots/$agentId/memory",
        params: { agentId: bot.id },
      })}
      noun="fact"
    />
  ));
  const rows = () =>
    [...view.container.querySelectorAll("[data-row^=by-bot-]")].map((row) =>
      row.getAttribute("data-row"),
    );
  await waitFor(() =>
    expect(rows()).toEqual(["by-bot-sales", "by-bot-support"]),
  );
  expect(view.queryByText("Chief of Staff")).toBeNull();
});

test("a coordinator already in hand is hidden too", async () => {
  serving({ redesign: true, looked: false });
  queryClient.setQueryData(chiefOfStaffKeys.state, {
    chiefOfStaff: STATE,
    off: null,
  });
  const view = draw(() => <RailIds />);
  await waitFor(() =>
    expect(view.container.querySelector("[data-rail]")?.textContent).toBe(
      "sales,support",
    ),
  );
});

test("paused, with nothing recorded this week, the Bot is still hidden, and the lists only read", async () => {
  // No usage this week, no morning brief sent, checks paused: nothing but its own state says there
  // is one, and the lists read that directly. A read makes nothing on the server, and the lists
  // never write.
  serving({ redesign: true, looked: false, paused: true });
  const view = draw(() => (
    <>
      <RailIds />
      <BotRoster />
    </>
  ));
  await waitFor(() =>
    expect(view.container.querySelector("[data-rail]")?.textContent).toBe(
      "sales,support",
    ),
  );
  expect(await view.findByText("Sales")).toBeTruthy();
  expect(view.queryByText("Chief of Staff")).toBeNull();
  await settleReactWork();
  expect(asked).toContainEqual(
    expect.stringMatching(/^GET .*\/chief-of-staff$/),
  );
  expect(asked.filter((request) => !request.startsWith("GET "))).toEqual([]);
});

test("today's design lists the Chief of Staff's Bot as before, and the rule asks nothing there", async () => {
  serving({ redesign: false });
  const view = draw(() => <BotRoster />);
  expect(await view.findByText("Chief of Staff")).toBeTruthy();
  await settleReactWork();
  expect(
    asked.filter((request) =>
      /\/(proactivity\/usage|morning-brief)$/.test(request),
    ),
  ).toEqual([]);
});

test("Checks across Bots has the design's parts in its order, and no Bot in it", async () => {
  serving({ redesign: true });
  const view = draw(ChecksAcrossBotsPage);
  await view.findByRole("switch", { name: "Pause checks across Bots" });
  await waitFor(() =>
    expect(view.getByRole("link", { name: /^Connections/ })).toBeTruthy(),
  );
  // The page's rows, each a link titled by its part (Back to Notifications is not one).
  const rows = [...view.container.querySelectorAll("a")].flatMap((link) => {
    const title = link.querySelector('[data-slot="item-title"]')?.textContent;
    return title ? [title] : [];
  });
  // The design's parts in its order, with what today's page has and the design leaves out kept:
  // Wakes when, What it has learned, Where pings go, and Made (the Chief of Staff's Made tab).
  expect(rows).toEqual([
    "Frequency",
    "Morning brief",
    "Wakes when",
    "Bots",
    "Connections",
    "What matters to you",
    "What it has learned",
    "Where pings go",
    "Recent checks",
    "Made",
  ]);
  // No Bot picker. The only rows into the Bot behind the checks are what wakes them and what they
  // learned, each on its Proactivity tab; never its chat.
  expect(view.queryByRole("combobox")).toBeNull();
  expect(view.queryByText(/Checked by|Who checks/)).toBeNull();
  expect(
    [...view.container.querySelectorAll("a")]
      .map((link) => link.getAttribute("href") ?? "")
      .filter((href) => href.startsWith("/bots/")),
  ).toEqual(["/bots/cos/proactivity", "/bots/cos/proactivity/learned"]);
});

test("the rule the web app and the phone share: OpenBot's own coordinator is left out, a Bot the person chose stays", () => {
  const own = coordinatorBotIds({ botId: "cos", builtIn: true });
  expect([...own]).toEqual(["cos"]);
  // A server from before `builtIn` answers without it: the Bot is still OpenBot's own.
  expect([...coordinatorBotIds({ botId: "cos" })]).toEqual(["cos"]);
  // The person chose Sales to run the checks: Sales stays theirs and listed; the Bot OpenBot made
  // for the role, kept aside, is not listed.
  const chosen = coordinatorBotIds({
    botId: "sales",
    builtIn: false,
    builtInBotId: "cos",
  });
  expect([...chosen]).toEqual(["cos"]);
  expect(coordinatorBotIds(null).size).toBe(0);
  const bots = [
    { id: "sales" },
    { id: "cos" },
    { id: "support", hidden: true },
  ];
  expect(listedBots(bots, true, own).map((bot) => bot.id)).toEqual(["sales"]);
  // Today's design lists it as before.
  expect(listedBots(bots, false, own).map((bot) => bot.id)).toEqual([
    "sales",
    "cos",
  ]);
  expect(showsBot("cos", true, own)).toBe(false);
  expect(showsBot("cos", false, own)).toBe(true);
});

/** Every source file under `dir`. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

test("set-up of the checks is offered only inside their setting, never on Home or in the Inbox", () => {
  const src = join(import.meta.dir, "..", "src");
  const home = [
    join(src, "routes", "_authed", "_app", "index.tsx"),
    ...readdirSync(join(src, "routes", "_authed", "_app"))
      .filter((name) => name.startsWith("inbox"))
      .map((name) => join(src, "routes", "_authed", "_app", name)),
    ...sources(join(src, "components", "inbox")),
    ...sources(join(src, "components", "redesign-shell")),
  ];
  // What sets the checks up (`SetUpSection`, `setUpChiefOfStaffMutationOptions`) or picks their Bot.
  const offer =
    /\b(SetUpSection|setUpChiefOfStaffMutationOptions|chooseChiefOfStaffBotMutationOptions)\b/;
  const offering = home
    .filter((file) => offer.test(readFileSync(file, "utf8")))
    .map((file) => relative(src, file));
  expect(offering).toEqual([]);
  // The setting itself never asks which Bot runs the checks, under any name ("Checked by" was one).
  const settings = join(src, "routes", "_authed", "settings");
  const picking = [
    ...sources(join(src, "components", "checks-across-bots")),
    ...readdirSync(settings)
      .filter((name) => name.startsWith("notifications_.checks"))
      .map((name) => join(settings, name)),
  ]
    .filter((file) =>
      /\bchooseChiefOfStaffBotMutationOptions\b|Checked by|Which Bot runs/.test(
        readFileSync(file, "utf8"),
      ),
    )
    .map((file) => relative(src, file));
  expect(picking).toEqual([]);
});
