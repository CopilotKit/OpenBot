import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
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
import userEvent from "@testing-library/user-event";
import { ChecksAcrossBotsSlot } from "@/components/checks-across-bots/notifications-rows";
import { ChiefOfStaffSection } from "@/components/chief-of-staff/settings-row";
import { PageShell } from "@/components/layout/page-shell";
import { getListChiefOfStaffMadeResponseMock } from "@/lib/api/generated/chief-of-staff/chief-of-staff.msw";
import { getGetMorningBriefResponseMock } from "@/lib/api/generated/tasks/tasks.msw";
import { authKeys } from "@/lib/auth/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { intervalLabel } from "@/lib/routines/merged";
import { queryClient } from "@/query-client";
import { Route as OldActivity } from "@/routes/_authed/_app/chief-of-staff.settings.activity";
import { Route as OldApps } from "@/routes/_authed/_app/chief-of-staff.settings.apps";
import { Route as OldSettings } from "@/routes/_authed/_app/chief-of-staff.settings.index";
import { Route as OldInstructions } from "@/routes/_authed/_app/chief-of-staff.settings.instructions";
import { Route as OldSchedule } from "@/routes/_authed/_app/chief-of-staff.settings.schedule";
import { Route as OlderSettings } from "@/routes/_authed/settings/chief-of-staff";
import { Route as OlderInstructions } from "@/routes/_authed/settings/chief-of-staff_.instructions";
import { Route as Brief } from "@/routes/_authed/settings/notifications_.brief";
import { Route as Checks } from "@/routes/_authed/settings/notifications_.checks";
import { Route as Activity } from "@/routes/_authed/settings/notifications_.checks_.activity";
import { Route as Bots } from "@/routes/_authed/settings/notifications_.checks_.bots";
import { Route as Connections } from "@/routes/_authed/settings/notifications_.checks_.connections";
import { Route as Frequency } from "@/routes/_authed/settings/notifications_.checks_.frequency";
import { Route as Instructions } from "@/routes/_authed/settings/notifications_.checks_.instructions";
import { Route as Made } from "@/routes/_authed/settings/notifications_.checks_.made";
import { Route as OldMade } from "@/routes/_authed/_app/chief-of-staff.made";
import { PREFERENCES_PATH, preferencesResponse } from "./accounts-api";
import { answerBotsList, sentRequest } from "./bots-api";
import { CHECK_INS_PATH, ORGANIZATION_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * CHECKS ACROSS BOTS: THE CHIEF OF STAFF'S SETTINGS, UNDER NOTIFICATIONS, WHERE THE NEW DESIGN IS ON.
 *
 * - Each old address of its settings (its page, Schedule, Activity, Apps, Instructions, and the older
 *   Settings addresses) lands on the page that holds the same setting now, replaced, not pushed.
 * - Opening the pages makes nothing and runs nothing. The server sets a Chief of Staff up on any read
 *   of it (its state, instructions, versions, apps, closed items) and Set up runs a first look, a paid
 *   run. So where none is known, those are never read, nothing but GET is sent, and the page offers
 *   Set up, the person's own press.
 * - Each setting saves through the operation that already saves it.
 * - Where the new design is off, or an older server says nothing of it, the new addresses go to
 *   today's pages, and Notifications keeps today's row.
 *
 * Drawn through the app's own route files (beforeLoad and component) with the router context the app
 * gives them, against a fake of OpenBot's API that answers in the spec's shapes and records every
 * request.
 */

const DEPLOYMENT = `${ORGANIZATION_PATH}/deployment`;
const ME = `${ORGANIZATION_PATH}/people/me`;
const CHIEF = `${ME}/chief-of-staff`;
/**
 * The reads that set a Chief of Staff up on the server when there is none, and Set up. Its state
 * (`getChiefOfStaff`) is not one: a server with the new design answers it null for a person with none
 * and makes nothing.
 */
const MAKES_ONE = [
  `${CHIEF}/instructions`,
  `${CHIEF}/instructions/versions`,
  `${CHIEF}/apps`,
  `${CHIEF}/closed-items`,
  `${CHIEF}/in-flight`,
  `${CHIEF}/set-up`,
];

const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();
const COS = { id: "cos", name: "Chief of Staff", avatarSeed: "cos-seed" };
const SALES = { id: "sales", name: "Sales", avatarSeed: "sales-seed" };

const STATE = {
  botId: "cos",
  name: "Chief of Staff",
  conversationId: "conv_cos",
  checkInId: "chk_cos",
  createdAt: ago(3000),
  lastRun: null,
  nextSweepAt: null,
  intervalMinutes: 240,
  covered: 1,
  apps: 1,
  paused: false,
  hasLooked: true,
  builtIn: true,
};

const coverage = (enabled: boolean) => [
  {
    botId: "sales",
    name: "Sales",
    owned: true,
    lastUsedAt: ago(60),
    enabled,
    route: "reports",
    proactive: true,
    paused: false,
  },
];

const LOOK = {
  id: "run_cos",
  kind: "look",
  bot: COS,
  chiefOfStaff: true,
  checkInId: "chk_cos",
  startedAt: ago(20),
  finishedAt: ago(19),
  wake: { source: "schedule", event: null, fromBots: [], inFlight: null },
  round: null,
  reads: { total: 0, apps: [] },
  outcome: {
    state: "raised",
    raised: 0,
    heldBack: 1,
    skipReason: null,
    why: null,
  },
  looks: 1,
  runNow: false,
  heldBack: [
    {
      itemId: "held_1",
      title: "Q4 pipeline closed above target",
      fromBot: SALES,
      raisedAnyway: false,
    },
  ],
};

const usage = (coordinator: boolean) => ({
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
    looks: coordinator ? 3 : 0,
    checkedNotWoken: 0,
    byBot: coordinator
      ? [
          {
            bot: COS,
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

const brief = (enabled: boolean, lastAt: string | null) => ({
  enabled,
  time: "08:00",
  timeZone: "Europe/London",
  weekdays: [1, 2, 3, 4, 5],
  nextAt: new Date(Date.now() + 86_400_000).toISOString(),
  lastAt,
  lastBriefId: lastAt ? "brief_1" : null,
});

const originalFetch = globalThis.fetch;
/** What getDeployment says of the new design; undefined is an older server that says nothing. */
let redesign: boolean | undefined = true;
let sent: { method: string; path: string; body: unknown }[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setCurrentOrganization("default");
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  setCurrentOrganization(undefined);
  GlobalRegistrator.unregister();
});

/**
 * OpenBot's API, as it answers. `coordinator`: whether the person has a Chief of Staff, as its state
 * answers. `looked`: whether it has left a trace in the other reads that make nothing (its looks this
 * week, a brief already sent); one OpenBot made on its own may not have looked yet.
 */
function serve({
  coordinator,
  looked = coordinator,
}: {
  coordinator: boolean;
  looked?: boolean;
}) {
  sent = [];
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "alice",
    email: "alice@example.com",
    name: "Alice",
    role: "user",
  });
  const saved = {
    covered: true,
    briefOn: true,
    paused: STATE.paused,
    intervalMinutes: STATE.intervalMinutes,
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = sentRequest(input, init);
    const method = request.method.toUpperCase();
    const path = pathOf(input);
    sent.push({ method, path, body: request.body });
    if (path === DEPLOYMENT)
      return Response.json({
        edition: "team",
        api: ["v2"],
        ...(redesign === undefined ? {} : { redesign }),
      });
    const bots = answerBotsList(input, init, {
      visible: [
        {
          id: "sales",
          name: "Sales",
          avatarSeed: "sales-seed",
          mine: true,
          systemOwned: false,
        },
      ],
    });
    if (bots) return bots;
    if (path === PREFERENCES_PATH)
      return preferencesResponse({
        preferences: {
          messageListEmphasis: "thread",
          selfHostBannerDismissed: true,
          narration: null,
          skin: "openbot",
          proactive: "on",
        },
      });
    if (path === CHECK_INS_PATH)
      return Response.json({ checkIns: [], allowed: true, nextCursor: null });
    if (path === `${ME}/proactivity/usage`) return Response.json(usage(looked));
    if (path === `${ME}/proactivity/activity`)
      return Response.json({
        looks: looked ? [LOOK] : [],
        nextCursor: null,
      });
    if (path === `${ME}/morning-brief`) {
      if (method === "PATCH")
        saved.briefOn =
          (request.body as { enabled?: boolean }).enabled ?? saved.briefOn;
      return Response.json(brief(saved.briefOn, looked ? ago(600) : null));
    }
    if (path === `${CHIEF}/coverage`) {
      if (method === "PATCH") {
        const [change] = (request.body as { bots: { enabled?: boolean }[] })
          .bots;
        if (change?.enabled !== undefined) saved.covered = change.enabled;
        return Response.json({ coverage: coverage(saved.covered) });
      }
      return Response.json({
        coverage: coverage(saved.covered),
        nextCursor: null,
      });
    }
    if (path === `${ORGANIZATION_PATH}/check-ins/chk_cos/event-wake-ups`)
      return Response.json({ eventWakeUps: [], nextCursor: null });
    // Its state, read, makes nothing: a person with none is answered null (getChiefOfStaff).
    if (path === CHIEF && method === "GET" && !coordinator)
      return Response.json({ chiefOfStaff: null, off: null });
    // Everything below sets one up on the server when there is none: only a known one is read.
    if (
      path === CHIEF ||
      path === `${CHIEF}/schedule` ||
      path === `${CHIEF}/bot`
    ) {
      // A change is kept, as the server keeps it, and read back on the next read.
      const body = (request.body ?? {}) as {
        paused?: boolean;
        intervalMinutes?: number;
      };
      if (body.paused !== undefined) saved.paused = body.paused;
      if (body.intervalMinutes) saved.intervalMinutes = body.intervalMinutes;
      return Response.json({
        chiefOfStaff: {
          ...STATE,
          paused: saved.paused,
          intervalMinutes: saved.intervalMinutes,
        },
        off: null,
      });
    }
    if (path === `${CHIEF}/apps`)
      return Response.json(
        method === "PATCH"
          ? {
              apps: [
                {
                  appId: "gmail",
                  name: "Gmail",
                  enabled: false,
                  needsReconnect: false,
                },
              ],
            }
          : {
              apps: [
                {
                  appId: "gmail",
                  name: "Gmail",
                  enabled: true,
                  needsReconnect: false,
                },
              ],
              nextCursor: null,
            },
      );
    if (path === `${CHIEF}/instructions`)
      return Response.json({
        text:
          method === "PUT"
            ? (request.body as { text: string }).text
            : "Raise only what needs me today.",
        version: method === "PUT" ? 2 : 1,
        source: method === "PUT" ? "edited" : "default",
        isDefault: method !== "PUT",
        createdAt: ago(60),
      });
    if (path === `${CHIEF}/instructions/versions`)
      return Response.json({
        versions: [
          {
            text: "Raise only what needs me today.",
            version: 1,
            source: "default",
            createdAt: ago(60),
          },
        ],
        nextCursor: null,
      });
    if (path === `${CHIEF}/closed-items`)
      return Response.json({ items: [], nextCursor: null });
    // What the Bots it covers made for the person: read only, and empty before there is one.
    if (path === `${CHIEF}/made`)
      return Response.json(
        looked
          ? getListChiefOfStaffMadeResponseMock()
          : { made: [], nextCursor: null },
      );
    // The last brief as it was posted, in the Chief of Staff's conversation.
    if (path === `${ME}/morning-briefs/brief_1`)
      return Response.json({
        ...getGetMorningBriefResponseMock(),
        id: "brief_1",
        conversationId: STATE.conversationId,
      });
    return Response.json({ detail: "Not found." }, { status: 404 });
  }) as typeof fetch;
  return saved;
}

const stub = (name: string) => () => <p data-stub={name}>{name}</p>;

/**
 * The app's routes for these pages, as their route files build them: the old addresses, the new
 * pages and Notifications' first group. `today`: stand-ins at today's addresses, to see where the new
 * addresses go with the new design off, without drawing today's pages.
 */
function drawn(at: string, { today = false } = {}) {
  const root = createRootRoute({ component: Outlet });
  // A route file's beforeLoad and component at its address here. The app's own route tree, when
  // another test file in the same run has loaded it, gives its options an id: that one is left out.
  const from = (path: string, options: object) => {
    const {
      id: _id,
      path: _path,
      ...own
    } = options as {
      id?: string;
      path?: string;
    };
    return createRoute({
      ...own,
      getParentRoute: () => root,
      path,
    } as never);
  };
  const router = createRouter({
    routeTree: root.addChildren([
      ...(today
        ? [
            from("/chief-of-staff/settings", {
              component: stub("Today's settings"),
            }),
            from("/chief-of-staff/settings/schedule", {
              component: stub("Today's schedule"),
            }),
            from("/chief-of-staff/settings/activity", {
              component: stub("Today's activity"),
            }),
            from("/chief-of-staff/settings/apps", {
              component: stub("Today's apps"),
            }),
            from("/chief-of-staff/settings/instructions", {
              component: stub("Today's instructions"),
            }),
          ]
        : [
            from("/chief-of-staff/settings", OldSettings.options),
            from("/chief-of-staff/settings/schedule", OldSchedule.options),
            from("/chief-of-staff/settings/activity", OldActivity.options),
            from("/chief-of-staff/settings/apps", OldApps.options),
            from(
              "/chief-of-staff/settings/instructions",
              OldInstructions.options,
            ),
          ]),
      from("/settings/chief-of-staff", OlderSettings.options),
      from("/settings/chief-of-staff/instructions", OlderInstructions.options),
      from("/settings/notifications", {
        // Notifications' first group, as notifications.tsx draws it, in a page of its own.
        component: () => (
          <PageShell title="Notifications">
            <ChecksAcrossBotsSlot today={<ChiefOfStaffSection />} />
          </PageShell>
        ),
      }),
      from("/settings/notifications/checks", Checks.options),
      from("/settings/notifications/checks/frequency", Frequency.options),
      from("/settings/notifications/checks/bots", Bots.options),
      from("/settings/notifications/checks/connections", Connections.options),
      from("/settings/notifications/checks/instructions", Instructions.options),
      from("/settings/notifications/checks/activity", Activity.options),
      from("/settings/notifications/checks/made", Made.options),
      from("/settings/notifications/brief", Brief.options),
      from("/chief-of-staff", { component: stub("Chief of Staff") }),
      ...(today
        ? [from("/chief-of-staff/made", { component: stub("Today's made") })]
        : [from("/chief-of-staff/made", OldMade.options)]),
      from("/inbox", { component: stub("Inbox") }),
      from("/artifacts/$artifactId", { component: stub("An artifact") }),
      from("/channel/$channelId", { component: stub("A conversation") }),
      from("/bots/$agentId/proactivity", {
        component: stub("A Bot's Proactivity"),
      }),
      from("/connections", { component: stub("Connectors") }),
    ]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

const NEW_PAGES = [
  "/settings/notifications",
  "/settings/notifications/checks",
  "/settings/notifications/checks/frequency",
  "/settings/notifications/checks/bots",
  "/settings/notifications/checks/connections",
  "/settings/notifications/checks/instructions",
  "/settings/notifications/checks/activity",
  "/settings/notifications/checks/made",
  "/settings/notifications/brief",
];

/** Opened, and every read it starts is in. */
async function opened(at: string, coordinator: boolean) {
  serve({ coordinator });
  const drawnAt = drawn(at);
  await waitFor(() =>
    expect(drawnAt.view.queryByRole("heading", { level: 1 })).not.toBeNull(),
  );
  // Read after read: a read that waits on another starts once that one is in.
  for (let round = 0; round < 3; round++) {
    await settleReactWork();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  }
  return drawnAt;
}

test("with the new design on, each old address of the settings lands on the page that holds them now", async () => {
  redesign = true;
  const cases: [string, string][] = [
    ["/chief-of-staff/settings", "/settings/notifications/checks"],
    [
      "/chief-of-staff/settings/schedule",
      "/settings/notifications/checks/frequency",
    ],
    [
      "/chief-of-staff/settings/activity",
      "/settings/notifications/checks/activity",
    ],
    [
      "/chief-of-staff/settings/apps",
      "/settings/notifications/checks/connections",
    ],
    [
      "/chief-of-staff/settings/instructions",
      "/settings/notifications/checks/instructions",
    ],
    ["/settings/chief-of-staff", "/settings/notifications/checks"],
    [
      "/settings/chief-of-staff/instructions",
      "/settings/notifications/checks/instructions",
    ],
    // What the Bots it covers made: a list of its own, never the Inbox.
    ["/chief-of-staff/made", "/settings/notifications/checks/made"],
  ];
  for (const [at, lands] of cases) {
    serve({ coordinator: true });
    const { router } = drawn(at);
    await waitFor(() => expect(router.state.location.pathname).toBe(lands));
    await settleReactWork();
    // Replaced, not pushed: Back doesn't lead to the old address and round again.
    expect(router.history.length).toBe(1);
    expect(sent.every((one) => one.method === "GET")).toBe(true);
    cleanup();
    queryClient.clear();
  }
});

test("where no Chief of Staff is known, opening any page reads nothing that sets one up and offers Set up", async () => {
  redesign = true;
  for (const at of NEW_PAGES) {
    const { router } = await opened(at, false);
    expect(router.state.location.pathname).toBe(at);
    expect(sent.filter((one) => one.method !== "GET")).toEqual([]);
    expect(sent.filter((one) => MAKES_ONE.includes(one.path))).toEqual([]);
    cleanup();
    queryClient.clear();
  }

  // Set up is the person's own press, on Checks across Bots, and the only thing that makes one.
  const { view } = await opened("/settings/notifications/checks", false);
  fireEvent.click(view.getByRole("button", { name: "Set up" }));
  await waitFor(() =>
    expect(sent.filter((one) => one.method !== "GET")).toEqual([
      { method: "POST", path: `${CHIEF}/set-up`, body: {} },
    ]),
  );
});

test("where one is known, opening the pages still sends nothing but reads", async () => {
  redesign = true;
  for (const at of NEW_PAGES) {
    await opened(at, true);
    expect(sent.filter((one) => one.method !== "GET")).toEqual([]);
    cleanup();
    queryClient.clear();
  }
});

/*
 * The coordinator's own check-in as OpenBot makes it for a person who uses a Bot: every 4 hours, not
 * looked yet this week, no brief sent (the post-ready check on staging 342 had just that). From
 * Notifications, Checks across Bots shows it on its schedule, with Pause and no Set up over it, and
 * Frequency opens its setting on the schedule it has. Nothing is written.
 */
test("a Chief of Staff that hasn't looked yet is shown on its schedule, and Frequency opens its setting", async () => {
  redesign = true;
  serve({ coordinator: true, looked: false });
  const { view, router } = drawn("/settings/notifications");
  fireEvent.click(
    await view.findByRole("link", { name: /^Checks across Bots/ }),
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(
      "/settings/notifications/checks",
    ),
  );
  await view.findByRole("switch", { name: "Pause checks across Bots" });
  const frequency = await view.findByRole("link", { name: /^Frequency/ });
  await waitFor(() =>
    expect(frequency.textContent).toContain(
      intervalLabel(STATE.intervalMinutes),
    ),
  );
  expect(view.queryByRole("button", { name: "Set up" })).toBeNull();
  fireEvent.click(frequency);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(
      "/settings/notifications/checks/frequency",
    ),
  );
  await waitFor(() =>
    expect(
      view.container
        .querySelector("[data-checks-row=every-240]")
        ?.getAttribute("aria-pressed"),
    ).toBe("true"),
  );
  await settleReactWork();
  expect(sent.filter((one) => one.method !== "GET")).toEqual([]);
});

/** The one write a press sent: its method, its address and what it carried. */
async function wrote(): Promise<{
  method: string;
  path: string;
  body: unknown;
}> {
  let found: (typeof sent)[number] | undefined;
  await waitFor(() => {
    found = sent.find((one) => one.method !== "GET");
    if (!found) throw new Error("nothing written yet");
  });
  return found as (typeof sent)[number];
}

test("each setting saves through the operation that saves it today", async () => {
  redesign = true;

  // Pause, on Checks across Bots.
  let page = await opened("/settings/notifications/checks", true);
  const pause = await waitFor(() =>
    page.view.getByRole("switch", { name: "Pause checks across Bots" }),
  );
  expect(pause.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(pause);
  expect(await wrote()).toEqual({
    method: "PATCH",
    path: CHIEF,
    body: { paused: true },
  });
  await waitFor(() => expect(pause.getAttribute("aria-checked")).toBe("true"));
  cleanup();
  queryClient.clear();

  // How often, on Frequency: the choice pressed is the one shown.
  page = await opened("/settings/notifications/checks/frequency", true);
  const hourly = await waitFor(() => {
    const found = page.view.container.querySelector<HTMLElement>(
      "[data-checks-row=every-60]",
    );
    if (!found) throw new Error("no choices yet");
    return found;
  });
  expect(
    page.view.container
      .querySelector("[data-checks-row=every-240]")
      ?.getAttribute("aria-pressed"),
  ).toBe("true");
  fireEvent.click(hourly);
  expect(await wrote()).toEqual({
    method: "PATCH",
    path: `${CHIEF}/schedule`,
    body: { intervalMinutes: 60 },
  });
  await waitFor(() => expect(hourly.getAttribute("aria-pressed")).toBe("true"));
  cleanup();
  queryClient.clear();

  // A Bot left out, on Bots.
  page = await opened("/settings/notifications/checks/bots", true);
  const sales = await waitFor(() =>
    page.view.getByRole("switch", { name: "Include Sales" }),
  );
  fireEvent.click(sales);
  const included = await wrote();
  expect([included.method, included.path]).toEqual([
    "PATCH",
    `${CHIEF}/coverage`,
  ]);
  expect((included.body as { bots: unknown[] }).bots).toEqual([
    { botId: "sales", enabled: false },
  ]);
  await waitFor(() => expect(sales.getAttribute("aria-checked")).toBe("false"));
  cleanup();
  queryClient.clear();

  // A connector no longer read, on Connectors.
  page = await opened("/settings/notifications/checks/connections", true);
  const gmail = await waitFor(() =>
    page.view.getByRole("switch", { name: "Read Gmail" }),
  );
  fireEvent.click(gmail);
  const read = await wrote();
  expect([read.method, read.path]).toEqual(["PATCH", `${CHIEF}/apps`]);
  cleanup();
  queryClient.clear();

  // The instructions, on What matters to you.
  page = await opened("/settings/notifications/checks/instructions", true);
  const box = await waitFor(() =>
    page.view.getByRole("textbox", { name: "What should reach you?" }),
  );
  await waitFor(() =>
    expect((box as HTMLTextAreaElement).value).toBe(
      "Raise only what needs me today.",
    ),
  );
  const user = userEvent.setup({ document });
  await user.clear(box);
  await user.type(box, "Only renewals.");
  await user.click(page.view.getByRole("button", { name: "Save" }));
  const instructions = await wrote();
  expect([instructions.method, instructions.path]).toEqual([
    "PUT",
    `${CHIEF}/instructions`,
  ]);
  expect((instructions.body as { text: string }).text).toBe("Only renewals.");
  cleanup();
  queryClient.clear();

  // Raise anyway, on Recent checks.
  page = await opened("/settings/notifications/checks/activity", true);
  const held = await waitFor(() =>
    page.view.getByRole("button", { name: /Raise anyway/ }),
  );
  fireEvent.click(held);
  const raised = await wrote();
  expect(raised.method).toBe("POST");
  expect(raised.path).toContain("held_1");
  cleanup();
  queryClient.clear();

  // The morning brief, on its own page.
  page = await opened("/settings/notifications/brief", true);
  const morning = await waitFor(() =>
    page.view.getByRole("switch", { name: "Morning brief" }),
  );
  expect(morning.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(morning);
  expect(await wrote()).toEqual({
    method: "PATCH",
    path: `${ME}/morning-brief`,
    body: { enabled: false },
  });
  await waitFor(() =>
    expect(morning.getAttribute("aria-checked")).toBe("false"),
  );
});

/*
 * FOUND RESTORING 1.5's DROPPED FEATURES: the Chief of Staff's Made list and its past briefs had no
 * way back in the new design. `/chief-of-staff/made` opened the Inbox, and the last brief was a date
 * that opened nothing. Made is a page of Checks across Bots again, the list today's Made tab reads,
 * and Last brief opens the conversation the brief was posted in, where every earlier brief is too.
 */
test("Made, under Checks across Bots, lists what the Bots made, each opening where it lives", async () => {
  redesign = true;
  const { view, router } = await opened("/settings/notifications/checks", true);
  fireEvent.click(await view.findByRole("link", { name: /^Made/ }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(
      "/settings/notifications/checks/made",
    ),
  );
  await view.findByRole("heading", { level: 1, name: "Made" });
  const [made] = getListChiefOfStaffMadeResponseMock().made;
  const row = await view.findByRole("link", {
    name: new RegExp(made?.title ?? "-"),
  });
  expect(row.getAttribute("href")).toBe(`/artifacts/${made?.artifactId}`);
  expect(sent.filter((one) => one.method !== "GET")).toEqual([]);
});

test("Last brief, on the morning brief's page, opens the conversation the brief was posted in", async () => {
  redesign = true;
  const { view, router } = await opened("/settings/notifications/brief", true);
  const last = await waitFor(() => {
    const found = view.container.querySelector<HTMLAnchorElement>(
      "a[data-checks-row=last-brief]",
    );
    expect(found).not.toBeNull();
    return found as HTMLAnchorElement;
  });
  fireEvent.click(last);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(
      `/channel/${STATE.conversationId}`,
    ),
  );
});

for (const said of [false, undefined] as const)
  test(`with the new design ${said === false ? "off" : "not said by an older server"}, the new addresses go to today's pages and Notifications keeps today's row`, async () => {
    redesign = said;
    const cases: [string, string][] = [
      ["/settings/notifications/checks", "/chief-of-staff/settings"],
      [
        "/settings/notifications/checks/frequency",
        "/chief-of-staff/settings/schedule",
      ],
      ["/settings/notifications/checks/bots", "/chief-of-staff/settings"],
      [
        "/settings/notifications/checks/connections",
        "/chief-of-staff/settings/apps",
      ],
      [
        "/settings/notifications/checks/instructions",
        "/chief-of-staff/settings/instructions",
      ],
      [
        "/settings/notifications/checks/activity",
        "/chief-of-staff/settings/activity",
      ],
      ["/settings/notifications/brief", "/chief-of-staff/settings"],
      ["/settings/notifications/checks/made", "/chief-of-staff/made"],
      ["/settings/chief-of-staff", "/chief-of-staff"],
    ];
    for (const [at, lands] of cases) {
      serve({ coordinator: true });
      const { router, view } = drawn(at, { today: true });
      await waitFor(() => expect(router.state.location.pathname).toBe(lands));
      expect(view.container.querySelector("[data-checks-row]")).toBeNull();
      cleanup();
      queryClient.clear();
    }

    // Notifications: today's row to the Chief of Staff's settings, and none of the new rows.
    serve({ coordinator: true });
    const { view } = drawn("/settings/notifications", { today: true });
    await waitFor(() =>
      expect(
        view.container.querySelector('a[href="/chief-of-staff/settings"]'),
      ).not.toBeNull(),
    );
    expect(view.container.querySelector("[data-checks-row]")).toBeNull();
    expect(
      within(view.container).queryByRole("switch", {
        name: "Proactivity for all your Bots",
      }),
    ).toBeNull();
  });
