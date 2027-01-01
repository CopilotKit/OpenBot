import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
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
import { ChiefOfStaffChatTab } from "@/components/chief-of-staff/chat-tab";
import { ChiefOfStaffOverConversation } from "@/components/chief-of-staff/in-conversation";
import { MADE_EMPTY } from "@/components/chief-of-staff/made-tab";
import { ChiefOfStaffSection } from "@/components/chief-of-staff/settings-row";
import { Toaster } from "@/components/ui/toast";
import type { ProactivityLook, TaskListEntry } from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import { cardNeededShown, hideCardNeeded } from "@/lib/plan/card-needed";
import { planQueryOptions } from "@/lib/plan/queries";
import { forgetWorkOnOpen } from "@/lib/plan/work-on-open";
import { queryClient } from "@/query-client";
import { Route as MadeRoute } from "@/routes/_authed/_app/chief-of-staff.made";
import { Route as ActivityRoute } from "@/routes/_authed/_app/chief-of-staff.settings.activity";
import { Route as AppsRoute } from "@/routes/_authed/_app/chief-of-staff.settings.apps";
import { Route as SettingsRoute } from "@/routes/_authed/_app/chief-of-staff.settings.index";
import { Route as InstructionsRoute } from "@/routes/_authed/_app/chief-of-staff.settings.instructions";
import { Route as ScheduleRoute } from "@/routes/_authed/_app/chief-of-staff.settings.schedule";
import { Route as TasksRoute } from "@/routes/_authed/_app/chief-of-staff.tasks";
import { Route as OldRoute } from "@/routes/_authed/settings/chief-of-staff";
import { Route as OldInstructionsRoute } from "@/routes/_authed/settings/chief-of-staff_.instructions";
import { PREFERENCES_PATH, preferencesResponse } from "./accounts-api";
import {
  answerBotAttention,
  answerBotsList,
  problemResponse,
  sentRequest,
} from "./bots-api";
import {
  CONVERSATIONS_PATH,
  conversationPage,
  TASKS_PATH,
  taskOf,
} from "./conversations-api";
import {
  answerScheduleLists,
  ORGANIZATION_PATH,
  pathOf,
} from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * The Chief of Staff's page (Proactivity 2, slice 1): first in the main menu, at /chief-of-staff,
 * with Chat, Tasks and Made, and its own Settings screen. It is simply there: opening the page
 * without one makes it, with no setup step. Its old address under Settings sends people here.
 *
 * Drawn through the app's own route files against a fake of OpenBot's API that answers in the
 * shapes the spec promises. Chat, the conversation itself, is the conversation screen every Bot
 * has, and is looked at in the browser (chief-of-staff-layout.test.tsx).
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  queryClient.clear();
  // What a page load started or stopped is that page load's; the next test opens the app afresh.
  forgetWorkOnOpen();
  hideCardNeeded();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const BASE = `${ORGANIZATION_PATH}/people/me/chief-of-staff`;
const now = new Date().toISOString();

const COVERAGE = [
  {
    botId: "sales",
    name: "Sales",
    owned: true,
    lastUsedAt: "2026-12-06T10:00:00Z",
    enabled: true,
    route: "reports",
    proactive: true,
  },
  {
    botId: "support",
    name: "Support",
    owned: false,
    lastUsedAt: null,
    enabled: true,
    route: "direct",
    proactive: false,
  },
];

const CHIEF = {
  botId: "cos",
  name: "Chief of Staff",
  conversationId: "conv_cos",
  checkInId: "chk_cos",
  createdAt: "2026-12-07T09:00:00Z",
  lastRun: {
    startedAt: now,
    outcome: "quiet",
    itemsRaised: 0,
    why: null,
  } as Record<string, unknown> | null,
  nextSweepAt: "2099-12-08T15:00:00Z" as string | null,
  intervalMinutes: 60 as number | undefined,
  covered: 2,
};

const INSTRUCTIONS_V2 = {
  text: "Raise only what needs a decision today.",
  version: 2,
  source: "edited",
  isDefault: false,
  createdAt: "2026-12-07T10:00:00Z",
};

const DEFAULT_TEXT =
  "Start every detail with Decision, Action, or For information.";

/** What a server that reads the person's apps adds to the Chief of Staff (OpenBot PR 3289). */
type SeesMore = Partial<{
  apps: number;
  paused: boolean;
  hasLooked: boolean;
  builtIn: boolean;
  builtInBotId: string | null;
}>;

/**
 * The Chief of Staff as a server that reads the person's apps answers it: every person allowed
 * proactivity has one (a read made it), not paused, OpenBot's own, and it has looked.
 */
const SEES_MORE: typeof CHIEF & SeesMore = {
  ...CHIEF,
  apps: 2,
  paused: false,
  hasLooked: true,
  builtIn: true,
  // OpenBot's own Bot for the role, named whichever Bot holds it.
  builtInBotId: "cos",
};

const APPS = [
  { appId: "gmail", name: "Gmail", enabled: true, needsReconnect: false },
  { appId: "slack", name: "Slack", enabled: true, needsReconnect: true },
];

const task = (
  id: string,
  title: string,
  status: "working" | "ready_for_review" | "resolved",
) =>
  taskOf({
    id,
    agentId: "sales",
    channelId: `c-${id}`,
    threadId: `t-${id}`,
    title,
    why: null,
    origin: "check_in",
    suggestionId: null,
    sourceApp: null,
    sourceLink: null,
    status,
    failure: null,
    failedAt: null,
    next: null,
    resolvedAt: status === "resolved" ? now : null,
    createdAt: now,
    updatedAt: now,
  } as never);

/** A Bot as an entry of the Tasks list names it. */
const listBot = (id: string, name: string, role: "holder" | "origin") => ({
  id,
  name,
  avatarSeed: `${id}-seed`,
  role,
});

/** One entry of the Tasks list, as `listTaskListEntries` answers it. */
const entry = (
  over: Partial<TaskListEntry> & Pick<TaskListEntry, "id" | "kind" | "title">,
): TaskListEntry => ({
  sourceId: over.id.split(":")[1] ?? over.id,
  state: "needs_you",
  speed: "today",
  rank: 1,
  detail: null,
  ask: "decision",
  bots: [listBot("sales", "Sales", "holder")],
  taskId: null,
  conversationId: null,
  link: null,
  sourceApp: null,
  waitingOn: null,
  looksDone: null,
  returnedAt: null,
  raisedAt: now,
  updatedAt: now,
  doneAt: null,
  ...over,
});

/** The whole list's counts, as the server works them out from its entries. */
const countsOf = (entries: TaskListEntry[]) => ({
  needsYou: entries.filter((one) => one.state === "needs_you").length,
  beingHandled: entries.filter((one) => one.state === "being_handled").length,
  done: entries.filter((one) => one.state === "done").length,
  now: entries.filter((one) => one.state === "needs_you" && one.speed === "now")
    .length,
});

/** One look of the activity log, as `listProactivityActivity` answers it. */
const look = (over: Partial<ProactivityLook> & Pick<ProactivityLook, "id">) =>
  ({
    kind: "look",
    bot: { id: "cos", name: "Chief of Staff", avatarSeed: "cos-seed" },
    chiefOfStaff: true,
    checkInId: "chk_cos",
    startedAt: now,
    finishedAt: now,
    wake: { source: "schedule", event: null, fromBots: [], inFlight: null },
    round: null,
    reads: { total: 0, apps: [] },
    outcome: {
      state: "quiet",
      raised: 0,
      heldBack: 0,
      skipReason: null,
      why: null,
    },
    looks: 1,
    runNow: false,
    heldBack: [],
    ...over,
  }) as ProactivityLook;

const USAGE = {
  looksPerDay: 24,
  timeZone: "Europe/London",
  today: {
    from: now,
    to: now,
    looks: 3,
    checkedNotWoken: 0,
    byBot: [],
    byWake: [],
  },
  week: {
    from: now,
    to: now,
    looks: 14,
    checkedNotWoken: 2,
    byBot: [
      {
        bot: { id: "cos", name: "Chief of Staff", avatarSeed: "cos-seed" },
        chiefOfStaff: true,
        looks: 12,
        inRounds: 0,
        runNow: 1,
        skipped: 0,
        allowanceUsed: 4,
      },
      {
        bot: { id: "support", name: "Support", avatarSeed: "support-seed" },
        chiefOfStaff: false,
        looks: 2,
        inRounds: 0,
        runNow: 0,
        skipped: 1,
        allowanceUsed: 2,
      },
    ],
    byWake: [
      { wake: "schedule", looks: 11, checks: 30 },
      { wake: "event", looks: 3, checks: 5 },
    ],
  },
};

const BRIEF = {
  enabled: true,
  time: "08:00",
  timeZone: "Europe/London",
  weekdays: [1, 2, 3, 4, 5],
  nextAt: "2099-12-10T08:00:00Z",
  lastAt: null,
  lastBriefId: null,
};

const WAKE_UP = {
  id: "wake_1",
  checkInId: "chk_cos",
  botId: "cos",
  source: "app",
  app: "gmail",
  eventType: "GMAIL_NEW_GMAIL_MESSAGE",
  eventName: "A new email arrives in Gmail",
  condition: "it's a customer complaint",
  enabled: true,
  delivery: "realtime",
  address: null,
  waitingForSecret: false,
  settings: {},
  lastEventAt: null,
  lastWokeAt: null,
  createdAt: now,
  updatedAt: now,
};

type Server = {
  state: {
    chiefOfStaff: (typeof CHIEF & SeesMore) | null;
    off: string | null;
  };
  coverage: typeof COVERAGE;
  apps: typeof APPS;
  closed: unknown[];
  made: unknown[] | "older";
  entries: TaskListEntry[];
  looks: ProactivityLook[];
  brief: typeof BRIEF;
  proactive: "on" | "off";
  /** What Run now answers. */
  run: unknown;
  /** Useful and Not useful are refused, as a server that can't save them answers. */
  feedbackFails?: boolean;
  /** The organization's plan; none, a server that needs none (every self-hosted one). */
  plan?: unknown;
};

let server: Server;
let writes: ReturnType<typeof sentRequest>[] = [];
/** Every path the app read. */
let reads: string[] = [];

beforeEach(() => {
  server = {
    state: { chiefOfStaff: CHIEF, off: null },
    coverage: COVERAGE.map((bot) => ({ ...bot })),
    apps: APPS.map((app) => ({ ...app })),
    closed: [],
    made: [],
    entries: [],
    looks: [],
    brief: { ...BRIEF },
    proactive: "on",
    run: { queued: true },
  };
  writes = [];
  reads = [];
  serve();
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "alice",
    email: "alice@example.com",
    name: "Alice",
    role: "user",
  });
});

/** The server, as the API answers, and every write the app sent to it in `writes`. */
function serve() {
  let instructions = { ...INSTRUCTIONS_V2 };
  const versions = [
    { ...INSTRUCTIONS_V2 },
    {
      text: DEFAULT_TEXT,
      version: 1,
      source: "default",
      createdAt: "2026-12-07T09:00:00Z",
    },
  ];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = sentRequest(input, init);
    const path = pathOf(input);
    if (sent.method === "GET") reads.push(path);
    else if (!path.endsWith("/bots/read")) writes.push(sent);
    const bots = answerBotsList(input, init, {
      visible: [
        ...COVERAGE.map((bot) => ({
          id: bot.botId,
          name: bot.name,
          avatarSeed: `${bot.botId}-seed`,
          mine: bot.owned,
          systemOwned: false,
        })),
        // OpenBot's own Chief of Staff, which the chooser offers as "OpenBot's own".
        {
          id: "cos",
          name: "Chief of Staff",
          avatarSeed: "cos-seed",
          mine: true,
          systemOwned: false,
        },
      ],
    });
    if (bots) return bots;
    const attention = answerBotAttention(input, init, { bots: [] });
    if (attention) return attention;
    const schedules = answerScheduleLists(input, init, {});
    if (schedules) return schedules;
    const PERSON = `${ORGANIZATION_PATH}/people/me`;
    if (path === `${PERSON}/task-list`) {
      const limit = Number(
        new URL(
          String(input instanceof Request ? input.url : input),
          "http://openbot.invalid",
        ).searchParams.get("limit") ?? 100,
      );
      return Response.json({
        entries: server.entries.slice(0, limit),
        counts: countsOf(server.entries),
        nextCursor: null,
      });
    }
    if (path === `${PERSON}/proactivity/activity`)
      return Response.json({ looks: server.looks, nextCursor: null });
    if (path === `${PERSON}/proactivity/usage`) return Response.json(USAGE);
    const raised = /\/proactivity\/held-back\/([^/]+)\/raise$/.exec(path);
    if (raised)
      return Response.json({
        itemId: `raised_${raised[1]}`,
        heldBackItemId: raised[1],
        alreadyRaised: false,
      });
    if (path === `${PERSON}/morning-brief`) {
      if (sent.method === "PATCH")
        server.brief = { ...server.brief, ...(sent.body as object) };
      return Response.json(server.brief);
    }
    if (path === `${ORGANIZATION_PATH}/check-ins/chk_cos/event-wake-ups`)
      return Response.json({ eventWakeUps: [WAKE_UP], nextCursor: null });
    const resolved = /\/tasks\/([^/]+)\/resolve$/.exec(path);
    if (resolved)
      return Response.json({
        task: task(resolved[1] as string, "Resolved", "resolved"),
      });
    // Useful or Not useful on an item, saved on the item, which its list entry then carries.
    const rated = /\/check-in-items\/([^/]+)\/feedback$/.exec(path);
    if (rated && sent.method === "POST") {
      if (server.feedbackFails)
        return problemResponse(503, "The server is busy.");
      const at = server.entries.findIndex(
        (one) => one.kind === "item" && one.sourceId === rated[1],
      );
      const listed = server.entries[at];
      if (!listed) return problemResponse(404, "Not found.");
      const said = sent.body as { verdict: string };
      const feedback = {
        verdict: said.verdict,
        reasons: [],
        ownWords: null,
        at: "2026-12-07T10:00:00Z",
      };
      const open = said.verdict === "useful";
      server.entries = open
        ? server.entries.map((one, index) =>
            index === at ? { ...one, feedback } : one,
          )
        : server.entries.filter((_, index) => index !== at);
      return Response.json({
        checkInItem: {
          id: listed.sourceId,
          botId: listed.bots[0]?.id ?? "cos",
          checkInId: "chk_cos",
          title: listed.title,
          detail: listed.detail ?? "",
          sourceApp: listed.sourceApp,
          sourceRef: null,
          sourceLink: listed.link,
          status: open ? "open" : "dismissed",
          pingId: null,
          deliveredAt: null,
          resolvedAt: open ? null : "2026-12-07T10:00:00Z",
          createdAt: listed.raisedAt,
          feedback,
        },
      });
    }
    const kept = /\/tasks\/([^/]+)\/keep-open$/.exec(path);
    if (kept)
      return Response.json(
        server.entries.find((one) => one.sourceId === kept[1]),
      );
    if (path === PREFERENCES_PATH)
      return preferencesResponse({
        preferences: {
          messageListEmphasis: "thread",
          selfHostBannerDismissed: true,
          narration: null,
          skin: "openbot",
          proactive: server.proactive,
        },
      });
    if (path === TASKS_PATH)
      return Response.json({ tasks: [], nextCursor: null });
    if (path === CONVERSATIONS_PATH) return Response.json(conversationPage([]));
    if (path === BASE && sent.method === "PATCH") {
      const { paused } = sent.body as { paused: boolean };
      server.state = {
        ...server.state,
        chiefOfStaff: server.state.chiefOfStaff && {
          ...server.state.chiefOfStaff,
          paused,
          nextSweepAt: paused ? null : CHIEF.nextSweepAt,
        },
      };
      return Response.json(server.state);
    }
    if (path === BASE) return Response.json(server.state);
    if (path === `${ORGANIZATION_PATH}/plan` && server.plan)
      return Response.json(server.plan);
    if (path === `${BASE}/bot` && sent.method === "PUT") {
      const { botId } = sent.body as { botId: string | null };
      const chosen = COVERAGE.find((bot) => bot.botId === botId);
      server.state = {
        ...server.state,
        chiefOfStaff: server.state.chiefOfStaff && {
          ...server.state.chiefOfStaff,
          botId: chosen?.botId ?? "cos",
          name: chosen?.name ?? "Chief of Staff",
          builtIn: !chosen,
        },
      };
      return Response.json(server.state);
    }
    if (path === `${BASE}/apps` && sent.method === "GET")
      return Response.json({ apps: server.apps, nextCursor: null });
    if (path === `${BASE}/apps` && sent.method === "PATCH") {
      const [change] = (sent.body as { apps: { appId: string }[] }).apps;
      server.apps = server.apps.map((app) =>
        app.appId === change?.appId ? { ...app, ...change } : app,
      );
      return Response.json({ apps: server.apps });
    }
    if (path === `${BASE}/set-up`) {
      // One a read made answers as it is, its first look started; none yet is made.
      if (server.state.chiefOfStaff?.hasLooked === false)
        return Response.json(server.state);
      server.state = {
        chiefOfStaff: { ...CHIEF, lastRun: null },
        off: null,
      };
      return Response.json(server.state);
    }
    if (path.endsWith("/check-ins/chk_cos/run"))
      return Response.json(server.run);
    if (path === `${BASE}/schedule` && sent.method === "PATCH") {
      const { intervalMinutes } = sent.body as { intervalMinutes: number };
      server.state = {
        ...server.state,
        chiefOfStaff: server.state.chiefOfStaff && {
          ...server.state.chiefOfStaff,
          intervalMinutes,
        },
      };
      return Response.json(server.state);
    }
    if (path === `${BASE}/coverage` && sent.method === "GET")
      return Response.json({ coverage: server.coverage, nextCursor: null });
    if (path === `${BASE}/coverage` && sent.method === "PATCH") {
      const [change] = (sent.body as { bots: { botId: string }[] }).bots;
      server.coverage = server.coverage.map((bot) =>
        bot.botId === change?.botId ? { ...bot, ...change } : bot,
      );
      return Response.json({ coverage: server.coverage });
    }
    if (path === `${BASE}/instructions` && sent.method === "GET")
      return Response.json(instructions);
    if (path === `${BASE}/instructions` && sent.method === "PUT") {
      instructions = {
        text: (sent.body as { text: string }).text,
        version: instructions.version + 1,
        source: "edited",
        isDefault: false,
        createdAt: "2026-12-07T11:00:00Z",
      };
      return Response.json(instructions);
    }
    if (path === `${BASE}/instructions/reset`) {
      instructions = {
        text: DEFAULT_TEXT,
        version: instructions.version + 1,
        source: "reset",
        isDefault: true,
        createdAt: "2026-12-07T12:00:00Z",
      };
      return Response.json(instructions);
    }
    if (path === `${BASE}/closed-items`)
      return Response.json({ items: server.closed, nextCursor: null });
    if (path === `${BASE}/instructions/versions`)
      return Response.json({ versions, nextCursor: null });
    if (path === `${BASE}/made`)
      return server.made === "older"
        ? problemResponse(404, "Not found.")
        : Response.json({ made: server.made, nextCursor: null });
    return Response.json({}, { status: 404 });
  }) as unknown as typeof fetch;
}

const stub = (name: string) => () => <p>{name}</p>;

/** What the server's Run now answers within ten minutes of a look that ran, and while one runs. */
const RECENT_LOOK = {
  queued: false,
  why: "Looked 3 minutes ago. You can look again in 7 minutes.",
  look: {
    runId: "run_recent",
    startedAt: "2026-12-07T09:57:00Z",
    conversationId: "c-cos",
    running: false,
  },
};
const RUNNING_LOOK = {
  queued: false,
  why: "Already looking, started 1 minute ago.",
  look: {
    runId: "run_now",
    startedAt: "2026-12-07T09:59:00Z",
    conversationId: "c-cos",
    running: true,
  },
};

/**
 * Its own page, as the app draws it: `/chief-of-staff` opens its conversation, over which the Chief
 * of Staff's part is drawn (`ChiefOfStaffOverConversation`), the conversation itself a stand-in.
 */
const OwnPage = {
  home: ChiefOfStaffChatTab,
  conversation: () => (
    <>
      <ChiefOfStaffOverConversation />
      <p>A conversation</p>
    </>
  ),
};

/**
 * The Chief of Staff's routes, its old addresses, and stand-ins for where its links go. `ownPage`:
 * its own page drawn as the app draws it, in place of the stand-ins for it.
 */
function drawn(at: string, { ownPage = false } = {}) {
  const root = createRootRoute({ component: Outlet });
  const route = (path: string, component: unknown, beforeLoad?: unknown) =>
    createRoute({
      getParentRoute: () => root,
      path,
      component: component as never,
      ...(beforeLoad ? { beforeLoad: beforeLoad as never } : {}),
    });
  const router = createRouter({
    routeTree: root.addChildren([
      route("/chief-of-staff", ownPage ? OwnPage.home : stub("Chat tab")),
      route("/chief-of-staff/tasks", TasksRoute.options.component),
      route("/chief-of-staff/made", MadeRoute.options.component),
      route("/chief-of-staff/settings", SettingsRoute.options.component),
      route(
        "/chief-of-staff/settings/schedule",
        ScheduleRoute.options.component,
      ),
      route(
        "/chief-of-staff/settings/activity",
        ActivityRoute.options.component,
      ),
      route(
        "/chief-of-staff/settings/instructions",
        InstructionsRoute.options.component,
      ),
      route("/chief-of-staff/settings/apps", AppsRoute.options.component),
      route("/connections", stub("Apps")),
      route("/settings/chief-of-staff", undefined, OldRoute.options.beforeLoad),
      route(
        "/settings/chief-of-staff/instructions",
        undefined,
        OldInstructionsRoute.options.beforeLoad,
      ),
      route("/settings/notifications", () => <ChiefOfStaffSection />),
      route("/bots", stub("Bots page")),
      route("/bots/$agentId/proactivity", stub("A Bot's Proactivity")),
      route("/artifacts/$artifactId", stub("An artifact")),
      route(
        "/channel/$channelId",
        ownPage ? OwnPage.conversation : stub("A conversation"),
      ),
      route("/routines", stub("Routines page")),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
      <Toaster />
    </QueryClientProvider>,
  );
  return { view, router };
}

test("the old address under Settings, and its instructions', send people to the new ones", async () => {
  const old = drawn("/settings/chief-of-staff");
  await waitFor(() =>
    expect(old.router.state.location.pathname).toBe("/chief-of-staff"),
  );
  expect(await old.view.findByText("Chat tab")).toBeTruthy();
  cleanup();
  const instructions = drawn("/settings/chief-of-staff/instructions");
  await waitFor(() =>
    expect(instructions.router.state.location.pathname).toBe(
      "/chief-of-staff/settings/instructions",
    ),
  );
  expect(
    await instructions.view.findByRole("textbox", { name: "Instructions" }),
  ).toBeTruthy();
});

test("it is simply there: opening its own page without one makes it once, with the defaults, and no setup step", async () => {
  server.state = { chiefOfStaff: null, off: null };
  const { view, router } = drawn("/chief-of-staff", { ownPage: true });
  await waitFor(() =>
    expect(
      writes.filter((write) => write.path === `${BASE}/set-up`),
    ).toHaveLength(1),
  );
  // Every Bot covered, on the default schedule: nothing to send but the request itself.
  expect(writes[0]).toMatchObject({ method: "POST", body: {} });
  expect(writes[0]?.key).toBeTruthy();
  // Made, its page is its conversation.
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(
      `/channel/${CHIEF.conversationId}`,
    ),
  );
  expect(view.queryByRole("button", { name: "Set up" })).toBeNull();
  await settleReactWork();
  expect(
    writes.filter((write) => write.path === `${BASE}/set-up`),
  ).toHaveLength(1);
});

/*
 * OPENING A PAGE NEVER STARTS A PAID RUN (S0, handoff bug 4). All tasks and Made only list: opening
 * either, a notification's link to one row (`?entry=`) included, neither makes a Chief of Staff nor
 * runs its first look, which would use one of the person's runs with no card check. Only its own
 * page does, through the same check as Look now. As a GET is safe (RFC 9110 9.2.1) and ChatGPT,
 * Gemini and Claude Code start scheduled work only on its schedule or the person's Run now.
 */
test("opening All tasks or Made, a notification's link to one row included, starts nothing", async () => {
  const runs = () =>
    writes.filter(
      (write) => write.path === `${BASE}/set-up` || write.path.endsWith("/run"),
    );
  for (const chiefOfStaff of [{ ...SEES_MORE, hasLooked: false }, null])
    for (const at of [
      "/chief-of-staff/tasks?entry=item_1",
      "/chief-of-staff/tasks",
      "/chief-of-staff/made",
    ]) {
      server.state = { chiefOfStaff, off: null };
      const { view } = drawn(at);
      await view.findByRole("heading", { name: /All tasks|Made/ });
      await settleReactWork();
      expect({
        at,
        chiefOfStaff: chiefOfStaff?.hasLooked,
        runs: runs(),
      }).toEqual({ at, chiefOfStaff: chiefOfStaff?.hasLooked, runs: [] });
      // One that never looked says so, with Look now, never that a look it didn't start is running.
      if (chiefOfStaff && at.endsWith("/tasks"))
        expect(
          view.container
            .querySelector("[data-empty]")
            ?.getAttribute("data-empty"),
        ).toBe("nothing");
      cleanup();
      queryClient.clear();
    }
});

test("while an admin has proactivity off it isn't made, and the page says who turned it off", async () => {
  server.state = { chiefOfStaff: null, off: "admin" };
  const { view } = drawn("/chief-of-staff/tasks");
  const notice = await view.findByText(
    "Your admin turned off proactivity for you.",
  );
  expect(
    notice.closest("[data-slot=proactivity-off]")?.getAttribute("data-off-by"),
  ).toBe("admin");
  // The admin's choice is theirs: no way to change it from here.
  expect(view.queryByRole("button", { name: "Settings" })).toBeNull();
  await settleReactWork();
  expect(writes).toHaveLength(0);
});

/*
 * Its page is its conversation now, with no tabs: All tasks is a page of its own, back to it, with
 * Look now and Settings. The status line is on its Settings (chief-of-staff-follows-looks.test.tsx).
 */
test("All tasks: back to the Chief of Staff, Look now and Settings, and no tabs", async () => {
  server.run = RECENT_LOOK;
  const { view, router } = drawn("/chief-of-staff/tasks");
  expect(await view.findByRole("heading", { name: "All tasks" })).toBeTruthy();
  expect(view.queryByRole("tab")).toBeNull();
  expect(
    view.queryByRole("navigation", { name: "Chief of Staff pages" }),
  ).toBeNull();
  expect(
    view
      .getByRole("button", { name: "Chief of Staff settings" })
      .getAttribute("href"),
  ).toBe("/chief-of-staff/settings");

  const look = view.container.querySelector<HTMLElement>("[data-look-now]");
  if (!look) throw new Error("no Look now in the header");
  expect(look.getAttribute("aria-label") ?? look.textContent).toBe("Look now");
  fireEvent.click(look);
  await waitFor(() =>
    expect(writes.map((write) => write.path)).toContain(
      `${ORGANIZATION_PATH}/check-ins/chk_cos/run`,
    ),
  );
  // One that ran minutes ago: said in a toast, never under the buttons, with Open to read it.
  const toast = await within(document.body).findByText(RECENT_LOOK.why);
  const header = look.closest("[data-slot=page-header]") ?? look.parentElement;
  expect(header?.textContent).not.toContain(RECENT_LOOK.why);
  const card = toast.closest("[data-slot=toast]") ?? document.body;
  fireEvent.click(
    within(card as HTMLElement).getByRole("button", { name: "Open" }),
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/chief-of-staff"),
  );
});

/*
 * FOUND ON THE TEST BOX (Proactivity 2): Look now right after a deploy, while a scheduled look ran,
 * was refused in red text under the buttons ("This Bot checked in less than ten minutes ago"), which
 * pushed the header down. Now the server gives the look already running and the page opens it in
 * Chat, with what is happening in a toast. Every Look now (the header's, the empty Tasks tab's)
 * answers the same way.
 */
test("Look now while a look is already running joins it: opens it in Chat and says so, moving nothing", async () => {
  server.run = RUNNING_LOOK;
  const { view, router } = drawn("/chief-of-staff/tasks");
  const empty = await waitFor(() => {
    const found = view.container.querySelector("[data-empty=nothing]");
    if (!found) throw new Error("not drawn yet");
    return found as HTMLElement;
  });
  const before = empty.innerHTML;
  fireEvent.click(within(empty).getByRole("button", { name: "Look now" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/chief-of-staff"),
  );
  expect(
    await within(document.body).findByText(
      "Already looking, started 1 minute ago.",
    ),
  ).toBeTruthy();
  // Nothing was refused, and nothing was written into the page for it.
  expect(within(document.body).queryByRole("alert")).toBeNull();
  expect(before).not.toContain("Already looking");
});

test("Tasks, empty: nothing needs you, with when it last looked and Look now", async () => {
  const { view } = drawn("/chief-of-staff/tasks");
  const empty = await waitFor(() => {
    const found = view.container.querySelector("[data-empty=nothing]");
    if (!found) throw new Error("not drawn yet");
    return found as HTMLElement;
  });
  expect(within(empty).getByText(/^Last looked /)).toBeTruthy();
  expect(within(empty).getByRole("button", { name: "Look now" })).toBeTruthy();
});

test("Tasks, empty with no Bots: it looks across your Bots, and New Bot", async () => {
  server.coverage = [];
  const { view } = drawn("/chief-of-staff/tasks");
  const make = await view.findByRole("button", { name: "New Bot" });
  expect(make.getAttribute("href")).toBe("/bots?new=true");
});

/** The Tasks list a person with a few Bots has: every kind, in every state, ranked as the server ranks. */
const FILLED: TaskListEntry[] = [
  entry({
    id: "item:item1",
    kind: "item",
    title: "Acme's renewal is due Friday",
    detail: "Decision: Rosa asked for the signed renewal by Friday.",
    speed: "now",
    rank: 1,
    sourceApp: "Gmail",
    link: "https://mail.google.com/mail/u/0/#inbox/1",
    bots: [
      listBot("cos", "Chief of Staff", "holder"),
      listBot("sales", "Sales", "origin"),
    ],
  }),
  entry({
    id: "approval:appr1",
    kind: "approval",
    title: "Send the follow-up to dana@acme.com",
    ask: "approval",
    speed: "now",
    rank: 2,
    conversationId: "c-appr",
  }),
  // A run outside any task stopped on an approval card in its conversation. A card's id is opaque.
  entry({
    id: "card:c-launch:call_1",
    kind: "card",
    title: "Post the launch note to #general",
    ask: "approval",
    speed: "now",
    rank: 3,
    conversationId: "c-launch",
  }),
  // A routine nobody is watching paused at its limit, outside any task, asking whether to keep going.
  entry({
    id: "card:c-scan:call_2",
    kind: "card",
    title: "Keep going with the competitor scan?",
    ask: "question",
    speed: "now",
    rank: 4,
    conversationId: "c-scan",
  }),
  entry({
    id: "question:q1",
    kind: "question",
    title: "Which quarter should the forecast cover?",
    ask: "question",
    rank: 5,
    conversationId: "c-q1",
  }),
  entry({
    id: "task:ready",
    kind: "task",
    title: "Draft the Q3 forecast",
    ask: "review",
    rank: 4,
    taskId: "ready",
    conversationId: "c-ready",
    looksDone: { botId: "sales", note: "The draft is ready.", at: now },
  }),
  entry({
    id: "task:working",
    kind: "task",
    title: "Sort the support queue",
    state: "being_handled",
    ask: "working",
    rank: 5,
    waitingOn: "app",
    conversationId: "c-working",
    bots: [listBot("support", "Support", "holder")],
  }),
  entry({
    id: "task:done",
    kind: "task",
    title: "Book the offsite",
    state: "done",
    ask: "working",
    rank: 6,
    conversationId: "c-done",
    doneAt: now,
  }),
];

test("Tasks, filled: one ranked list, Now first, Being handled, Done folded, and the sidebar's count", async () => {
  server.entries = FILLED;
  const { view } = drawn("/chief-of-staff/tasks");
  expect(await view.findByText("Acme's renewal is due Friday")).toBeTruthy();
  const rows = [
    ...view.container.querySelectorAll<HTMLElement>(
      "[data-slot=task-list-entry]",
    ),
  ];
  // In the server's order, never sorted again; only Now items carry the Now mark.
  expect(rows.map((row) => row.getAttribute("data-entry-kind"))).toEqual([
    "item",
    "approval",
    "card",
    "card",
    "question",
    "task",
    "task",
  ]);
  expect(
    rows.map((row) => row.querySelector("[data-slot=badge]")?.textContent),
  ).toEqual(["Now", "Now", "Now", "Now", undefined, undefined, undefined]);
  // What a Bot is stopped on (an approval, a question, a card) is marked as waiting on the person.
  expect(rows.map((row) => row.hasAttribute("data-stopped"))).toEqual([
    false,
    true,
    true,
    true,
    true,
    false,
    false,
  ]);
  // Where the Chief of Staff's item came from: its Bots, by name.
  expect(rows[0]?.textContent).toContain("From Sales");
  // The item's own actions: Work on it, Useful / Not useful, dismiss.
  expect(
    within(rows[0] as HTMLElement).getByRole("button", { name: "Work on it" }),
  ).toBeTruthy();
  expect(
    view.getByRole("button", { name: "Dismiss Acme's renewal is due Friday" }),
  ).toBeTruthy();
  // Approvals and questions open where they are answered.
  expect(
    view
      .getByRole("button", {
        name: "Review: Send the follow-up to dana@acme.com",
      })
      .getAttribute("href"),
  ).toBe("/channel/c-appr");
  expect(
    view
      .getByRole("button", {
        name: "Answer: Which quarter should the forecast cover?",
      })
      .getAttribute("href"),
  ).toBe("/channel/c-q1");
  // So do cards a run is stopped on, in a task or outside one: Review for an approval card, Answer
  // for any other.
  expect(
    view
      .getByRole("button", {
        name: "Review: Post the launch note to #general",
      })
      .getAttribute("href"),
  ).toBe("/channel/c-launch");
  expect(
    view
      .getByRole("button", {
        name: "Answer: Keep going with the competitor scan?",
      })
      .getAttribute("href"),
  ).toBe("/channel/c-scan");
  const headings = [...view.container.querySelectorAll("section h2")].map(
    (heading) => heading.firstChild?.textContent,
  );
  expect(headings).toEqual(["Needs you", "Being handled", "Done"]);
  // Being handled says what the task is on; Done is folded until asked.
  expect(rows[6]?.textContent).toContain("Waiting on a connector");
  const show = view.getByRole("button", { name: "Show done tasks" });
  expect(show.getAttribute("aria-expanded")).toBe("false");
  expect(view.queryByText("Book the offsite")).toBeNull();
  fireEvent.click(show);
  expect(await view.findByText("Book the offsite")).toBeTruthy();
  // Needs you carries the list's own count, the one the sidebar's Needs you row shows.
  expect(
    view.container.querySelector("[data-slot=page-section-count]")?.textContent,
  ).toBe("6");
});

/** The Useful button on the Needs you row of the item titled `title`. */
function usefulOn(view: ReturnType<typeof drawn>["view"], title: string) {
  const row = [
    ...view.container.querySelectorAll<HTMLElement>(
      "[data-slot=task-list-entry][data-entry-kind=item]",
    ),
  ].find((one) => one.textContent?.includes(title));
  if (!row) throw new Error(`No item row for ${title}`);
  return within(row).getByRole("button", { name: "Useful" });
}

test("Tasks: Useful on a Needs you item shows it rated at once, and still after a reload", async () => {
  // Dec 14: the board drew every item as never rated, so a saved thumb up stayed an outline.
  server.entries = FILLED;
  const title = "Acme's renewal is due Friday";
  const first = drawn("/chief-of-staff/tasks");
  await first.view.findByText(title);
  const useful = usefulOn(first.view, title);
  expect(useful.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(useful);
  await waitFor(() =>
    expect(usefulOn(first.view, title).getAttribute("aria-pressed")).toBe(
      "true",
    ),
  );
  // Filled in, as a rated thumb is.
  expect(
    usefulOn(first.view, title).querySelector(".icon-thumb-up-filled"),
  ).toBeTruthy();
  // A reload reads the list again from the server, and it is still rated.
  cleanup();
  queryClient.clear();
  const again = drawn("/chief-of-staff/tasks");
  await again.view.findByText(title);
  expect(usefulOn(again.view, title).getAttribute("aria-pressed")).toBe("true");
});

test("Tasks: a Useful the server can't save goes back to unrated and says so", async () => {
  server.entries = FILLED;
  server.feedbackFails = true;
  const title = "Acme's renewal is due Friday";
  const { view } = drawn("/chief-of-staff/tasks");
  await view.findByText(title);
  fireEvent.click(usefulOn(view, title));
  expect(await view.findByRole("alert")).toBeTruthy();
  expect(usefulOn(view, title).getAttribute("aria-pressed")).toBe("false");
});

test("Tasks: a task its Bot says looks finished is the person's to mark done, or to keep open", async () => {
  server.entries = FILLED;
  const { view } = drawn("/chief-of-staff/tasks");
  fireEvent.click(await view.findByRole("button", { name: "Not yet" }));
  await waitFor(() =>
    expect(writes.map((write) => write.path)).toContain(
      `${ORGANIZATION_PATH}/tasks/ready/keep-open`,
    ),
  );
  fireEvent.click(view.getByRole("button", { name: "Mark done" }));
  await waitFor(() =>
    expect(writes.map((write) => write.path)).toContain(
      `${ORGANIZATION_PATH}/tasks/ready/resolve`,
    ),
  );
  expect(writes.every((write) => write.key)).toBe(true);
});

test("Made, empty and from a server from before Made: its artifacts show up here", async () => {
  const first = drawn("/chief-of-staff/made");
  expect(await first.view.findByText(MADE_EMPTY)).toBeTruthy();
  cleanup();
  queryClient.clear();
  server.made = "older";
  const older = drawn("/chief-of-staff/made");
  expect(await older.view.findByText(MADE_EMPTY)).toBeTruthy();
  expect(older.view.queryByRole("alert")).toBeNull();
});

/*
 * FOUND IN DOGFOODING (14 Dec 2026): Made said "what your Chief of Staff and its Bots finished for
 * you" beside Tasks, and a person looked there for that morning's routine run. Neither Made nor Done
 * lists routine runs, so each says where they are, with a link a person (and a screen reader) can
 * follow: Routines.
 */
test("Made and Done each point to Routines, where routine runs are", async () => {
  const made = drawn("/chief-of-staff/made");
  const toRoutines = await made.view.findByRole("link", { name: "Routines" });
  expect(toRoutines.getAttribute("href")).toBe("/routines");
  fireEvent.click(toRoutines);
  expect(await made.view.findByText("Routines page")).toBeTruthy();
  cleanup();
  queryClient.clear();

  server.entries = FILLED;
  const { view } = drawn("/chief-of-staff/tasks");
  const done = (
    await view.findByRole("button", { name: "Show done tasks" })
  ).closest("section") as HTMLElement;
  expect(
    within(done).getByRole("link", { name: "Routines" }).getAttribute("href"),
  ).toBe("/routines");
});

test("Made, filled: newest first, each opening where it lives", async () => {
  server.made = [
    {
      id: "artifact:a1",
      kind: "artifact",
      title: "Monday brief",
      botId: "cos",
      conversationId: "conv_cos",
      artifactId: "a1",
      artifactKind: "document",
      madeAt: now,
    },
    {
      id: "artifact:a2",
      kind: "artifact",
      title: "Pipeline review deck",
      botId: "sales",
      conversationId: "c-sales",
      artifactId: "a2",
      artifactKind: "slides",
      madeAt: "2026-12-01T09:00:00Z",
    },
  ];
  const { view } = drawn("/chief-of-staff/made");
  await view.findByText("Monday brief");
  const rows = [
    ...view.container.querySelectorAll<HTMLElement>("[data-row=made-row]"),
  ];
  expect(rows.map((row) => row.getAttribute("href"))).toEqual([
    "/artifacts/a1",
    "/artifacts/a2",
  ]);
  expect(rows[1]?.textContent).toContain("Sales");
});

test("Settings: each Bot opens its Proactivity tab, says where it reports, and its switch saves at once", async () => {
  const { view } = drawn("/chief-of-staff/settings");
  const sales = await view.findByRole("link", { name: "Sales proactivity" });
  expect(sales.getAttribute("href")).toBe("/bots/sales/proactivity");
  expect(sales.textContent).toContain("Reports to your Chief of Staff");
  expect(
    view.getByRole("link", { name: "Support proactivity" }).textContent,
  ).toContain("Reaches you directly");
  expect(view.getByText("Bots you start using join switched on.")).toBeTruthy();

  fireEvent.click(view.getByRole("switch", { name: "Cover Support" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "PATCH",
    path: `${BASE}/coverage`,
    body: { bots: [{ botId: "support", enabled: false }] },
  });
  // The switch and the line under the name say the same, from one value.
  const support = () =>
    view.container.querySelector<HTMLElement>(
      "[data-row=coverage-row][data-bot-id=support]",
    );
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Cover Support" })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
  expect(
    support()?.querySelector("[data-covered]")?.getAttribute("data-covered"),
  ).toBe("false");

  // Every other row: Activity, the switch for all Bots, the morning brief, Schedule, Wakes when, where
  // pings go, instructions, learned, and Usage.
  const activity = await view.findByText(
    /^3 looks today and 14 looks this week\. See every look/,
  );
  expect(activity.closest("a")?.getAttribute("href")).toBe(
    "/chief-of-staff/settings/activity",
  );
  expect(
    view.getByRole("switch", { name: "Proactivity for all your Bots" }),
  ).toBeTruthy();
  expect(
    (await view.findByRole("switch", { name: "Morning brief" })).getAttribute(
      "aria-checked",
    ),
  ).toBe("true");
  const row = (slot: string) =>
    view.container
      .querySelector(`[data-settings-row=${slot}]`)
      ?.getAttribute("href");
  expect(row("schedule")).toBe("/chief-of-staff/settings/schedule");
  // What wakes it between looks lives on its own Bot's Proactivity tab, where Add event is.
  expect(row("wakes-when")).toBe("/bots/cos/proactivity");
  await waitFor(() =>
    expect(
      view.container.querySelector("[data-settings-row=wakes-when]")
        ?.textContent,
    ).toContain(
      "A new email arrives in Gmail, only if it's a customer complaint",
    ),
  );
  expect(row("where-pings-go")).toBe("/settings/notifications");
  expect(row("instructions")).toBe("/chief-of-staff/settings/instructions");
  expect(row("learned")).toBe("/bots/cos/proactivity");
  // Usage: looks by Bot and by what woke them, this week.
  await waitFor(() =>
    expect(
      [
        ...view.container.querySelectorAll(
          "[data-row=usage-bot], [data-row=usage-wake]",
        ),
      ].map((fact) => fact.textContent),
    ).toEqual([
      "Chief of Staff12 looks this week.",
      "Support2 looks this week.",
      "Woken by its schedule11 looks this week.",
      "Woken by connector events3 looks this week.",
    ]),
  );
});

test("Settings: the morning brief turns off as soon as its switch is pressed", async () => {
  const { view } = drawn("/chief-of-staff/settings");
  fireEvent.click(await view.findByRole("switch", { name: "Morning brief" }));
  await waitFor(() =>
    expect(
      writes.find((write) => write.path.endsWith("/people/me/morning-brief")),
    ).toMatchObject({ method: "PATCH", body: { enabled: false } }),
  );
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Morning brief" })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
});

test("Settings: the switch for all Bots is here, and turning it off is saved for the person", async () => {
  const { view } = drawn("/chief-of-staff/settings");
  const all = await view.findByRole("switch", {
    name: "Proactivity for all your Bots",
  });
  await waitFor(() => expect(all.getAttribute("aria-checked")).toBe("true"));
  fireEvent.click(all);
  await waitFor(() =>
    expect(writes.some((write) => write.path === PREFERENCES_PATH)).toBe(true),
  );
  expect(
    writes.find((write) => write.path === PREFERENCES_PATH)?.body,
  ).toMatchObject({ proactive: "off" });
});

test("Schedule: a new schedule is saved as soon as it is picked, with when it last looked and looks next", async () => {
  const { view } = drawn("/chief-of-staff/settings/schedule");
  const often = await view.findByRole("combobox", {
    name: "How often it looks",
  });
  expect(often.textContent).toBe("Every hour");
  expect(view.getByText("Last look")).toBeTruthy();
  expect(view.getByText("Next look")).toBeTruthy();
  const user = userEvent.setup({ document });
  await user.click(often);
  await user.click(await view.findByRole("option", { name: "Twice a day" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "PATCH",
    path: `${BASE}/schedule`,
    body: { intervalMinutes: 720 },
  });
  await waitFor(() =>
    expect(
      view.getByRole("combobox", { name: "How often it looks" }).textContent,
    ).toBe("Twice a day"),
  );
});

/*
 * FOUND IN THE PRODUCT: OpenBot stopped a look (the step limit, or a Bot that kept repeating
 * itself) and its note went to a thread the app never shows. The server answers it as `failed` with
 * a `stopReason`: Last look says it stopped and why, never as a failure, and never "Checked".
 */
test("Schedule: a look OpenBot stopped says it stopped and why under Last look, never as a failure", async () => {
  const why =
    "OpenBot stopped this look because the Bot kept repeating itself. It looks again at its next check.";
  server.state = {
    chiefOfStaff: {
      ...CHIEF,
      lastRun: {
        outcome: "failed",
        trigger: "schedule",
        skipReason: null,
        stopReason: "repeating",
        why,
        itemsRaised: 0,
        startedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        finishedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      },
    } as unknown as typeof CHIEF,
    off: null,
  };
  const { view } = drawn("/chief-of-staff/settings/schedule");
  const line = await view.findByText(new RegExp(why));
  expect(line.dataset.state).toBe("stopped");
  expect(line.textContent).toMatch(/^Stopped /);
  expect(line.className).toContain("text-warning");
  expect(line.className).not.toContain("text-destructive");
  // Read in full: why it stopped is the point.
  expect(line.className).toContain("line-clamp-none");
});

/*
 * FOUND BY THE PAUSE-AND-ASK JOURNEY (12 Dec 2026): a look paused at its limit, waiting on the person,
 * read "Looking" here, while the Bot's own check-in line read it as waiting. Its state reads running
 * (a closed list), and `pausedRunId` says it waits; every reader asks the one rule
 * (shared/paused-look.ts). A server that predates the field sends none: that look reads as running.
 */
test("Activity: a look paused at its limit reads as waiting on the person, never as looking", async () => {
  const running = {
    state: "running" as const,
    raised: 0,
    heldBack: 0,
    skipReason: null,
    why: null,
  };
  server.looks = [
    look({
      id: "run_paused",
      finishedAt: null,
      outcome: { ...running, pausedRunId: "paused_1" },
    }),
    look({
      id: "run_looking",
      finishedAt: null,
      outcome: { ...running, pausedRunId: null },
    }),
    look({ id: "run_older_server", finishedAt: null, outcome: running }),
  ];
  const { view } = drawn("/chief-of-staff/settings/activity");
  await waitFor(() =>
    expect(view.container.querySelectorAll("[data-row=look-row]").length).toBe(
      3,
    ),
  );
  const rows = [
    ...view.container.querySelectorAll<HTMLElement>("[data-row=look-row]"),
  ];
  expect(
    rows.map((row) => ({
      outcome: row.getAttribute("data-outcome"),
      waiting: row.getAttribute("data-waiting"),
      badge: row
        .querySelector("[data-slot=badge]")
        ?.getAttribute("data-variant"),
    })),
  ).toEqual([
    { outcome: "running", waiting: "true", badge: "warning" },
    { outcome: "running", waiting: "false", badge: "in-progress" },
    { outcome: "running", waiting: "false", badge: "in-progress" },
  ]);
});

test("Activity: every look with what woke it, what it read and its cost, and what it held back, with Raise anyway", async () => {
  server.looks = [
    look({
      id: "run_event",
      bot: { id: "support", name: "Support", avatarSeed: "support-seed" },
      chiefOfStaff: false,
      checkInId: null,
      kind: "event_check",
      wake: {
        source: "event",
        event: {
          // As the end-to-end test of Proactivity 2 saw it: the sender and the event's identifier.
          app: "github",
          name: "issue_comment.created",
          condition: "only customer complaints",
          summary: "From Dana: Lunch?",
        },
        fromBots: [],
        inFlight: null,
      },
      outcome: {
        state: "not_woken",
        raised: 0,
        heldBack: 0,
        skipReason: null,
        why: "It wasn't a customer complaint.",
      },
      looks: 0,
    }),
    look({
      id: "run_cos",
      reads: {
        total: 15,
        apps: [
          { app: "Gmail", count: 12 },
          { app: "Slack", count: 3 },
        ],
      },
      outcome: {
        state: "held_back",
        raised: 0,
        heldBack: 1,
        skipReason: null,
        why: null,
      },
      heldBack: [
        {
          itemId: "held1",
          title: "A ticket was closed",
          fromBot: {
            id: "support",
            name: "Support",
            avatarSeed: "support-seed",
          },
          raisedAnyway: false,
        },
      ],
    }),
  ];
  const { view } = drawn("/chief-of-staff/settings/activity");
  await view.findByText("A ticket was closed");
  const rows = [
    ...view.container.querySelectorAll<HTMLElement>("[data-row=look-row]"),
  ];
  expect(rows.map((row) => row.getAttribute("data-outcome"))).toEqual([
    "not_woken",
    "held_back",
  ]);
  // An event checked and not woken: what it was, why not, and that it cost nothing.
  const said = (row?: HTMLElement) =>
    row?.querySelector("[data-slot=look-line]")?.textContent;
  expect(said(rows[0])).toBe(
    "Checked an event: Someone comments on GitHub. Cost no look.",
  );
  // In plain words, never "github: issue_comment.created".
  expect(rows[0]?.textContent).not.toContain("issue_comment");
  expect(rows[0]?.textContent).toContain("It wasn't a customer complaint.");
  // A look: what it read, by app, and its cost.
  expect(said(rows[1])).toBe(
    "Looked on its schedule. Read 12 items from Gmail and 3 from Slack. Counted as 1 look.",
  );
  const headings = [...view.container.querySelectorAll("section h2")].map(
    (heading) => heading.firstChild?.textContent,
  );
  expect(headings).toEqual(["Held back", "Looks"]);
  fireEvent.click(view.getByRole("button", { name: "Raise anyway" }));
  await waitFor(() =>
    expect(writes.map((write) => write.path)).toContain(
      `${ORGANIZATION_PATH}/people/me/proactivity/held-back/held1/raise`,
    ),
  );
  expect(
    await view.findByText("Raised", { selector: "[data-slot=badge]" }),
  ).toBeTruthy();
});

/*
 * FOUND IN THE END-TO-END TEST (Proactivity 2): a Look now row read "1 look, from Look now's", glued
 * from pieces. Every wake kind, at one and at two, drawn on the Activity screen, reads as the one
 * whole sentence it should (shared/proactivity-look-words.ts). The wording is what is under test.
 */
test("Activity: every wake kind, at one look and at two, reads as a whole sentence", async () => {
  const reads = (count: number) => ({
    total: count,
    apps: [{ app: "Gmail", count }],
  });
  const kinds: [string, Partial<ProactivityLook>, string, string][] = [
    [
      "schedule",
      {
        wake: { source: "schedule", event: null, fromBots: [], inFlight: null },
      },
      "Looked on its schedule. Read 1 item from Gmail. Counted as 1 look.",
      "Looked on its schedule. Read 2 items from Gmail. Counted as 2 looks.",
    ],
    [
      "brief",
      { wake: { source: "brief", event: null, fromBots: [], inFlight: null } },
      "Looked for your morning brief. Read 1 item from Gmail. Counted as 1 look.",
      "Looked for your morning brief. Read 2 items from Gmail. Counted as 2 looks.",
    ],
    [
      "run_now",
      {
        runNow: true,
        wake: { source: "run_now", event: null, fromBots: [], inFlight: null },
      },
      "Looked because you pressed Look now. Read 1 item from Gmail. Counted as 1 look for Look now, not a scheduled one.",
      "Looked because you pressed Look now. Read 2 items from Gmail. Counted as 2 looks for Look now, not scheduled ones.",
    ],
    [
      "event",
      {
        wake: {
          source: "event",
          event: { app: "Gmail", name: "A new email" },
          fromBots: [],
          inFlight: null,
        } as unknown as ProactivityLook["wake"],
      },
      "Looked for an event in Gmail: A new email. Read 1 item from Gmail. Counted as 1 look.",
      "Looked for an event in Gmail: A new email. Read 2 items from Gmail. Counted as 2 looks.",
    ],
    [
      "bot_report",
      {
        wake: {
          source: "bot_report",
          event: null,
          fromBots: [
            { id: "sales", name: "Sales", avatarSeed: "s" },
            { id: "support", name: "Support", avatarSeed: "t" },
          ],
          inFlight: null,
        } as unknown as ProactivityLook["wake"],
      },
      "Looked because Sales and Support reported something. Read 1 item from Gmail. Counted as 1 look.",
      "Looked because Sales and Support reported something. Read 2 items from Gmail. Counted as 2 looks.",
    ],
    [
      "in_flight",
      {
        wake: {
          source: "in_flight",
          event: null,
          fromBots: [],
          inFlight: { title: "Draft the Q3 forecast" },
        } as unknown as ProactivityLook["wake"],
      },
      "Looked because something under way changed: Draft the Q3 forecast. Read 1 item from Gmail. Counted as 1 look.",
      "Looked because something under way changed: Draft the Q3 forecast. Read 2 items from Gmail. Counted as 2 looks.",
    ],
  ];
  server.looks = kinds.flatMap(([kind, over]) =>
    [1, 2].map((count) =>
      look({
        id: `${kind}_${count}`,
        ...over,
        looks: count,
        reads: reads(count),
      }),
    ),
  );
  const { view } = drawn("/chief-of-staff/settings/activity");
  await waitFor(() =>
    expect(view.container.querySelectorAll("[data-row=look-row]").length).toBe(
      kinds.length * 2,
    ),
  );
  const lines = [
    ...view.container.querySelectorAll("[data-slot=look-line]"),
  ].map((line) => line.textContent);
  expect(lines).toEqual(kinds.flatMap(([, , one, two]) => [one, two]));
});

test("Notifications keeps a row that opens the Chief of Staff's settings", async () => {
  const { view } = drawn("/settings/notifications");
  const row = await view.findByRole("link", {
    name: /Proactivity and your Chief of Staff/,
  });
  expect(row.getAttribute("href")).toBe("/chief-of-staff/settings");
});

test("instructions: edit and Save adds a version, a past version goes back in the box, Reset puts back the default", async () => {
  const { view } = drawn("/chief-of-staff/settings/instructions");
  const box = (await view.findByRole("textbox", {
    name: "Instructions",
  })) as HTMLTextAreaElement;
  await waitFor(() => expect(box.value).toBe(INSTRUCTIONS_V2.text));
  expect(
    view.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(await view.findByText("Version 2")).toBeTruthy();
  expect(view.getByText("Version 1")).toBeTruthy();

  const user = userEvent.setup({ document });
  await user.clear(box);
  await user.type(box, "Raise only what needs me before noon.");
  await user.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "PUT",
    path: `${BASE}/instructions`,
    body: { text: "Raise only what needs me before noon." },
  });

  fireEvent.click(view.getByRole("button", { name: "Use version 1" }));
  expect(box.value).toBe(DEFAULT_TEXT);

  fireEvent.click(view.getByRole("button", { name: "Reset to default" }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]).toMatchObject({
    method: "POST",
    path: `${BASE}/instructions/reset`,
  });
  await waitFor(() => expect(box.value).toBe(DEFAULT_TEXT));
});

/*
 * Everyone allowed proactivity simply has a Chief of Staff: a read makes it, and its first look runs
 * live the first time they open its page. Nobody presses Set up for one they already have.
 * (OpenBot PR 3289's rows: first look, Pause, Which Bot, and Apps it reads, now on its own page and
 * Settings screen.)
 */
const setUps = () => writes.filter((write) => write.path === `${BASE}/set-up`);

test("a Chief of Staff that has never looked runs its first look once, as its own page opens", async () => {
  server.state = {
    chiefOfStaff: { ...SEES_MORE, hasLooked: false },
    off: null,
  };
  const first = drawn("/chief-of-staff", { ownPage: true });
  await waitFor(() => expect(setUps()).toHaveLength(1));
  expect(setUps()[0]).toMatchObject({ method: "POST", body: {} });
  expect(setUps()[0]?.key).toBeTruthy();
  // Its page is its conversation: the person watches it look there.
  expect(first.router.state.location.pathname).toBe(
    `/channel/${CHIEF.conversationId}`,
  );
  expect(first.view.queryByRole("button", { name: "Set up" })).toBeNull();

  // Read again behind the page, and opened again while that look runs: no second look.
  await queryClient.invalidateQueries();
  cleanup();
  const again = drawn("/chief-of-staff", { ownPage: true });
  await again.view.findByText("A conversation");
  await settleReactWork();
  expect(setUps()).toHaveLength(1);
});

test("no first look while it is paused, proactivity is off, or it has looked already", async () => {
  for (const [chiefOfStaff, off] of [
    [{ ...SEES_MORE, hasLooked: false, paused: true }, null],
    [{ ...SEES_MORE, hasLooked: false }, "person"],
    [{ ...SEES_MORE, hasLooked: true }, null],
  ] as const) {
    writes = [];
    server.state = { chiefOfStaff, off };
    const { view } = drawn("/chief-of-staff", { ownPage: true });
    await view.findByText("A conversation");
    await settleReactWork();
    expect(setUps()).toHaveLength(0);
    cleanup();
    queryClient.clear();
  }
});

/*
 * The first look, and making one where a server from before didn't, run as its own page opens, and
 * each is a run of the person's plan: so each asks what Look now asks first. With the free trial used
 * up and no card, the dialog that says why opens, as it does for Look now, and nothing is sent.
 */
test("its own page's first look with no card stops at the card check, as Look now does", async () => {
  server.plan = {
    required: true,
    status: "none",
    trialEndsAt: null,
    renewsAt: null,
    addCardUrl: "https://pay.example.com/add-card",
    freeRunsAllowance: 50,
  };
  for (const chiefOfStaff of [{ ...SEES_MORE, hasLooked: false }, null]) {
    writes = [];
    server.state = { chiefOfStaff, off: null };
    drawn("/chief-of-staff", { ownPage: true });
    await waitFor(() => expect(cardNeededShown()).toBeTrue());
    await settleReactWork();
    expect(setUps()).toHaveLength(0);
    cleanup();
    queryClient.clear();
    hideCardNeeded();
    forgetWorkOnOpen();
  }

  // Look now, pressed on All tasks with the plan as the app holds it, stops at the same check.
  writes = [];
  server.state = { chiefOfStaff: SEES_MORE, off: null };
  const tasks = drawn("/chief-of-staff/tasks");
  await tasks.view.findByRole("heading", { name: "All tasks" });
  await queryClient.fetchQuery(planQueryOptions());
  await settleReactWork();
  const [lookNow] = tasks.view.getAllByRole("button", { name: /Look now/ });
  await userEvent.click(lookNow as HTMLElement);
  expect(cardNeededShown()).toBeTrue();
  expect(writes.filter((write) => write.path.endsWith("/run"))).toHaveLength(0);
});

test("Settings: Your connectors opens the list where each switch changes one connector", async () => {
  server.state = { chiefOfStaff: SEES_MORE, off: null };
  const settings = drawn("/chief-of-staff/settings");
  const row = await waitFor(() => {
    const found = settings.view.container.querySelector<HTMLElement>(
      '[data-settings-row="your-apps"]',
    );
    if (!found?.textContent?.includes("Gmail")) throw new Error("not yet");
    return found;
  });
  expect(row.textContent).toContain("Gmail, Slack");
  expect(row.closest("a")?.getAttribute("href")).toBe(
    "/chief-of-staff/settings/apps",
  );
  // The switches live on that screen alone, not on Settings.
  expect(
    settings.view.queryByRole("switch", { name: "Read Gmail" }),
  ).toBeNull();
  cleanup();

  const { view } = drawn("/chief-of-staff/settings/apps");
  const gmail = await view.findByRole("switch", { name: "Read Gmail" });
  expect(gmail.getAttribute("aria-checked")).toBe("true");
  // Slack's connection was cut off: the row says so and links to Apps.
  const slack = view.container.querySelector('[data-app-id="slack"]');
  expect(
    slack &&
      within(slack as HTMLElement)
        .getByRole("link", { name: "Connectors in the sidebar" })
        .getAttribute("href"),
  ).toBe("/connections");

  fireEvent.click(gmail);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "PATCH",
    path: `${BASE}/apps`,
    body: { apps: [{ appId: "gmail", enabled: false }] },
  });
  expect(writes[0]?.key).toBeTruthy();
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Read Gmail" })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
});

test("Settings: Pause sends paused, and When it looks says it won't look until it is started again", async () => {
  server.state = { chiefOfStaff: SEES_MORE, off: null };
  const { view } = drawn("/chief-of-staff/settings");
  const pause = await view.findByRole("switch", {
    name: "Pause your Chief of Staff",
  });
  expect(pause.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(pause);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "PATCH",
    path: BASE,
    body: { paused: true },
  });
  await waitFor(() =>
    expect(
      view.container.querySelector('[data-settings-row="schedule"]')
        ?.textContent,
    ).toContain("Paused."),
  );
  fireEvent.click(
    view.getByRole("switch", { name: "Pause your Chief of Staff" }),
  );
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]?.body).toEqual({ paused: false });
});

test("Settings: any of the person's own Bots can be the Chief of Staff, and OpenBot's own again", async () => {
  server.state = { chiefOfStaff: SEES_MORE, off: null };
  const { view } = drawn("/chief-of-staff/settings");
  const chooser = await view.findByRole("combobox", {
    name: "Which Bot is your Chief of Staff",
  });
  expect(chooser.textContent).toBe("OpenBot's own");
  const user = userEvent.setup({ document });
  await user.click(chooser);
  // Their own Bots only: Support is shared with them, and OpenBot's own is offered once.
  expect(await view.findByRole("option", { name: "Sales" })).toBeTruthy();
  expect(view.queryByRole("option", { name: "Support" })).toBeNull();
  expect(view.queryByRole("option", { name: "Chief of Staff" })).toBeNull();
  await user.click(view.getByRole("option", { name: "Sales" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "PUT",
    path: `${BASE}/bot`,
    body: { botId: "sales" },
  });
  await waitFor(() =>
    expect(
      view.getByRole("combobox", { name: "Which Bot is your Chief of Staff" })
        .textContent,
    ).toBe("Sales"),
  );

  // While Sales holds the role, OpenBot's own Bot is still offered once, as OpenBot's own, never also
  // by its name. Red before: it was listed twice, "OpenBot's own" and "Chief of Staff".
  await user.click(
    view.getByRole("combobox", { name: "Which Bot is your Chief of Staff" }),
  );
  await view.findByRole("option", { name: "OpenBot's own" });
  expect(
    view.getAllByRole("option").map((option) => option.textContent),
  ).toEqual(["OpenBot's own", "Sales"]);
  await user.click(view.getByRole("option", { name: "OpenBot's own" }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]?.body).toEqual({ botId: null });
  await waitFor(() =>
    expect(
      view.getByRole("combobox", { name: "Which Bot is your Chief of Staff" })
        .textContent,
    ).toBe("OpenBot's own"),
  );
  // And after switching back: each Bot once.
  await user.click(
    view.getByRole("combobox", { name: "Which Bot is your Chief of Staff" }),
  );
  await view.findByRole("option", { name: "Sales" });
  expect(
    view.getAllByRole("option").map((option) => option.textContent),
  ).toEqual(["OpenBot's own", "Sales"]);
});

test("Settings: a server from before it named OpenBot's own Bot still offers it once while it holds the role", async () => {
  const { builtInBotId: _named, ...older } = SEES_MORE;
  server.state = { chiefOfStaff: older, off: null };
  const { view } = drawn("/chief-of-staff/settings");
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("combobox", {
      name: "Which Bot is your Chief of Staff",
    }),
  );
  await view.findByRole("option", { name: "Sales" });
  expect(
    view.getAllByRole("option").map((option) => option.textContent),
  ).toEqual(["OpenBot's own", "Sales"]);
});

test("a server from before the Chief of Staff read apps shows no apps, Pause or Bot chooser, and asks for none", async () => {
  const { view } = drawn("/chief-of-staff/settings");
  await view.findByRole("switch", { name: "Cover Sales" });
  await settleReactWork();
  expect(
    view.container.querySelector('[data-settings-row="your-apps"]'),
  ).toBeNull();
  expect(
    view.queryByRole("switch", { name: "Pause your Chief of Staff" }),
  ).toBeNull();
  expect(
    view.queryByRole("combobox", { name: "Which Bot is your Chief of Staff" }),
  ).toBeNull();
  expect(reads).not.toContain(`${BASE}/apps`);
  expect(setUps()).toHaveLength(0);
});

/** One thing a Bot reported that the Chief of Staff closed, as `listChiefOfStaffClosedItems` answers it. */
const closedItem = (
  id: string,
  botId: string,
  title: string,
  outcome: "raised" | "held",
) => ({
  item: {
    id,
    botId,
    checkInId: `chk_${botId}`,
    title,
    detail: null,
    sourceApp: null,
    sourceRef: null,
    sourceLink: null,
    status: "superseded",
    pingId: null,
    deliveredAt: null,
    resolvedAt: null,
    createdAt: "2026-12-07T08:00:00Z",
  },
  outcome,
  raisedAsItemId: outcome === "raised" ? "item_9" : null,
  closedAt: "2026-12-07T09:00:00Z",
});

test("Settings: What it closed lists what the Bots reported, each raised or held back", async () => {
  server.closed = [
    closedItem("item_1", "sales", "Renewal for Acme is due Friday", "raised"),
    closedItem("item_2", "support", "A ticket was closed", "held"),
  ];
  const { view } = drawn("/chief-of-staff/settings");
  expect(await view.findByText("Renewal for Acme is due Friday")).toBeTruthy();
  const rows = view.container.querySelectorAll("[data-row=closed-row]");
  expect([...rows].map((row) => row.getAttribute("data-outcome"))).toEqual([
    "raised",
    "held",
  ]);
  expect(
    view.getByText("Raised 1, held back 1, in the last 30 days."),
  ).toBeTruthy();
  // Every Bot's, or one Bot's.
  expect(view.getByRole("combobox", { name: "Whose reports" })).toBeTruthy();
});
