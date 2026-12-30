import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { join } from "node:path";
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
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { Glob } from "bun";
import type { ReactNode } from "react";
import { BotRoutinesAndTriggers } from "@/components/bot-admin/routines-and-triggers";
import { ProactivityTab } from "@/components/bot-proactivity/proactivity-tab";
import { BotActivitySections } from "@/components/bot-profile/activity";
import { StatusLine } from "@/components/chief-of-staff/page-frame";
import { ChiefOfStaffScheduleScreen } from "@/components/chief-of-staff/schedule-screen";
import { WhenItLooksSection } from "@/components/chief-of-staff/settings-page";
import { BillingLayer } from "@/components/licence/billing-bar";
import { CardNeededDialog } from "@/components/plan/card-needed-dialog";
import { GoalPage } from "@/components/responsibilities/goal-page";
import { ProactivityPointer } from "@/components/routines/proactivity-pointer";
import { RoutinePage } from "@/components/routines/routine-page";
import { RoutineRow } from "@/components/routines/routine-row";
import { RoutinesList } from "@/components/routines/routines-list";
import { CheckInsSection } from "@/components/settings/check-ins";
import { ActivityCard } from "@/components/settings-tools/activity-card";
import { ManageBotRoutinesCard } from "@/components/settings-tools/manage-bot-routines-card";
import { ManageChiefOfStaffCard } from "@/components/settings-tools/manage-chief-of-staff-card";
import { WakeUpRow } from "@/components/settings-tools/manage-event-wake-ups-card";
import { CheckInPage } from "@/components/suggestions/check-in-page";
import type { AgentProfile } from "@/lib/agents/queries";
import type { Billing } from "@/lib/api/generated/model";
import type { BotRoutineRecord } from "@/lib/bot-routines/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { hideCardNeeded } from "@/lib/plan/card-needed";
import type { ProactiveSetting } from "@/lib/proactive";
import type { ResponsibilityRecord } from "@/lib/responsibilities";
import type { RoutineRecord } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse, PREFERENCES_PATH } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { activityResponse, answerBotsList, botOperationPath } from "./bots-api";
import { CONVERSATIONS_PATH, TASKS_PATH } from "./conversations-api";
import {
  answerScheduleLists,
  goalTriggersPath,
  ORGANIZATION_PATH,
  pathOf,
} from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * NOTHING PROMISES A RUN WHILE OPENBOT IS READ-ONLY, AND EVERY PROMISE COMES BACK ONCE SOMEBODY HAS PAID.
 *
 * FOUND IN THE BROWSER (Dec 2026): a locked OpenBot listed a routine as "Weekdays at 09:00 · Next run
 * tomorrow", over a page that said "It runs on its schedule". Nothing runs then. The server's next time is
 * no help: it either moves on past runs that are refused, or stands still and falls into the past, where
 * the app would say "Due". So both are drawn here, on every surface that says when a Bot works next, side
 * by side; then the plan is paid and each says when again, on the page that was open all along.
 *
 * The last test holds the class: a new reader of a next time has to ask (`useReadOnly`) or say why not.
 */

const BOT = "inbox";
const NAME = "Inbox Bot";
const ORG = ORGANIZATION_PATH;
const AGENT = {
  id: BOT,
  name: NAME,
  endpoint: null,
  mine: true,
} as AgentProfile;
const MADE = "2026-11-10T08:00:00Z";
const inHours = (hours: number) =>
  new Date(Date.now() + hours * 3_600_000).toISOString();

let locked = true;
let next = inHours(20);
/** Whether the Bot's check-in and the goal's trigger are on. */
let on = true;
const writes: string[] = [];

const billing = (): Billing => ({
  status: locked ? "locked" : "none",
  since: "2026-12-14T09:00:00.000Z",
  asOf: null,
  trialEndsAt: null,
  trialDaysLeft: null,
  locksAt: null,
  daysUntilLock: null,
  lockReason: locked ? "payment_failed" : null,
  canPay: true,
  billingUrl: "http://localhost/api/auth/hosted/billing",
  connected: true,
  noticeDue: false,
  cardExpiresOn: null,
});

const routine = (over: Partial<RoutineRecord> = {}): RoutineRecord => ({
  id: "routine-1",
  botId: BOT,
  schedule: "Weekdays at 09:00",
  cron: "0 9 * * 1-5",
  timezone: "UTC",
  instruction: "Check the queue.",
  title: "Morning queue check",
  conversation: { id: "c1", name: null, title: "Queue", gone: false },
  enabled: true,
  nextRunAt: next,
  lastRun: null,
  goalId: null,
  createdAt: MADE,
  ...over,
});
const goalRoutine = (enabled = true) =>
  routine({ id: "routine-2", goalId: "goal-1", enabled });
const goal: ResponsibilityRecord = {
  id: "goal-1",
  botId: BOT,
  conversationId: "c1",
  threadId: "t1",
  title: "Watch the queue",
  instruction: "Tell me when the queue backs up.",
  successCriteria: "The queue is empty.",
  status: "active",
  progress: "",
  lastResult: null,
  subscriptions: [],
  recurring: false,
  endsWhenMet: false,
  createdAt: MADE,
  updatedAt: MADE,
  completedAt: null,
};
const check = (): ProactiveSetting => ({
  id: "check-1",
  botId: BOT,
  conversationId: "own-inbox",
  subject: "",
  focus: "",
  sourceLink: null,
  enabled: true,
  intervalMinutes: 60,
  followsChiefOfStaff: false,
  nextRunAt: next,
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  lastRun: null,
  createdAt: MADE,
  updatedAt: MADE,
});
const chief = () => ({
  botId: "cos",
  name: "Chief of Staff",
  conversationId: "conv-cos",
  checkInId: "check-cos",
  createdAt: MADE,
  lastRun: null,
  nextSweepAt: next,
  intervalMinutes: 240,
  covered: 1,
  apps: 1,
  paused: false,
  hasLooked: true,
  builtIn: true,
});
const wakeUp = {
  id: "wake-1",
  checkInId: "check-1",
  botId: BOT,
  source: "app",
  app: "gmail",
  eventType: "GMAIL_NEW_GMAIL_MESSAGE",
  eventName: "A new email arrives in Gmail",
  condition: null,
  enabled: true,
  waitingForSecret: false,
  address: null,
  lastWokeAt: null,
  createdAt: MADE,
};
const trigger = () => ({
  id: "trigger-1",
  goalId: "goal-1",
  kind: "webhook",
  config: { kind: "webhook", filter: { eventTypes: [] } },
  hasSecret: true,
  enabled: on,
  path: "/api/events/triggers/trigger-1",
  url: "http://localhost/api/events/triggers/trigger-1",
  address: null,
  createdAt: MADE,
  updatedAt: MADE,
});
const adminItem = (over: Partial<BotRoutineRecord>): BotRoutineRecord => ({
  id: "r1",
  kind: "routine",
  name: "Friday forecast",
  state: "on",
  source: null,
  when: "Every Friday at 4:00 PM",
  onlyIf: null,
  does: null,
  partOf: null,
  createdBy: { id: "u1", name: "Raj Patel" },
  postsIn: { conversationId: null, title: null, newEachRun: false },
  lastRun: null,
  nextRunAt: next,
  canResume: true,
  ...over,
});
const scheduled = (over: object) => ({
  id: "follow-up:1",
  kind: "follow_up",
  title: "Ask how it went",
  status: "due",
  at: next,
  detail: null,
  channelId: null,
  needsYou: false,
  stoppable: false,
  cancellable: false,
  pausedRunId: null,
  ...over,
});

const originalFetch = globalThis.fetch;
beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(() => {
  locked = true;
  next = inHours(20);
  on = true;
  writes.length = 0;
  queryClient.clear();
  setCurrentOrganization("default");
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    eventWakeUps: true,
    licenceStatus: true,
  });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "GET" && !path.endsWith("/billing/refresh"))
      writes.push(`${method} ${path}`);
    if (path.startsWith(`${ORG}/billing`)) return Response.json(billing());
    if (path === `${ORG}/people/me/chief-of-staff`)
      return Response.json({ chiefOfStaff: chief(), off: null });
    if (path === `${ORG}/people/me/morning-brief`)
      return Response.json({
        enabled: true,
        time: "08:00",
        timeZone: "UTC",
        weekdays: [1, 2, 3, 4, 5],
        nextAt: next,
        lastAt: null,
        lastBriefId: null,
      });
    if (path === `${ORG}/bots/${BOT}/check-in-pause`)
      return Response.json({ pause: null });
    if (path.endsWith("/event-wake-ups"))
      return Response.json({ eventWakeUps: [wakeUp], nextCursor: null });
    if (path === ME_PATH)
      return meResponse({
        user: { id: "me", name: "Ada", email: "ada@example.com", admin: true },
      } as never);
    if (path === PREFERENCES_PATH)
      return Response.json({ proactive: "on", skin: "openbot" });
    if (path === botOperationPath(BOT, "activity"))
      return activityResponse({
        scheduled: [
          scheduled({}),
          scheduled({
            id: "routine:routine-1",
            kind: "routine",
            title: "Morning queue check",
          }),
        ],
      } as never);
    if (path === `${ORG}/bots/${BOT}/routines-and-triggers`)
      return Response.json({
        items: [
          adminItem({}),
          adminItem({
            id: "t1",
            kind: "trigger",
            name: "New deals",
            nextRunAt: null,
          }),
        ],
        nextCursor: null,
      });
    if (path === goalTriggersPath("goal-1"))
      return Response.json({ triggers: [trigger()], nextCursor: null });
    if (path === TASKS_PATH)
      return Response.json({ tasks: [], nextCursor: null });
    if (path === CONVERSATIONS_PATH)
      return Response.json({ conversations: [], nextCursor: null });
    return (
      answerScheduleLists(input, init, {
        routines: [routine(), goalRoutine()],
        goals: [goal],
        checkIns: [{ ...check(), enabled: on }],
      }) ??
      answerBotsList(input, init, {
        visible: [{ id: BOT, name: NAME, mine: true }],
      }) ??
      approvalInboxResponse(input) ??
      Response.json({ detail: "not served" }, { status: 404 })
    );
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  cleanup();
  hideCardNeeded();
  await settleReactWork();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  setCurrentOrganization(undefined);
  await GlobalRegistrator.unregister();
});

const back = { to: "/" } as const;

/** Every surface that says when a Bot works next, with what it says of it once OpenBot is paid for. */
const SURFACES: Record<string, { draw: () => ReactNode; says: RegExp }> = {
  "a routine's row": {
    draw: () => (
      <RoutineRow
        row={{
          kind: "routine",
          id: "routine-1",
          agentId: BOT,
          routine: routine(),
        }}
      />
    ),
    says: /Weekdays at 09:00.*Next run/,
  },
  "a goal's row": {
    draw: () => (
      <RoutineRow
        row={{
          kind: "goal",
          id: "goal-1",
          agentId: BOT,
          goal,
          routines: [goalRoutine()],
        }}
      />
    ),
    says: /Next run/,
  },
  "a check-in's row": {
    draw: () => (
      <RoutineRow
        row={{
          kind: "check-in",
          id: "check-1",
          agentId: BOT,
          checkIn: check(),
        }}
      />
    ),
    says: /Next run/,
  },
  "the list of routines": { draw: () => <RoutinesList />, says: /Acts/ },
  "a routine's page": {
    draw: () => <RoutinePage back={back} routine={routine()} />,
    says: /It runs on its schedule/,
  },
  "the page of a routine an event starts": {
    draw: () => (
      <RoutinePage
        back={back}
        routine={routine({ schedule: "When a new email arrives", cron: "" })}
      />
    ),
    says: /It runs /,
  },
  "a goal's page": {
    draw: () => <GoalPage back={back} goal={goal} routines={[goalRoutine()]} />,
    says: /start it\..*Starts it on a schedule/,
  },
  "a check-in's page": {
    draw: () => (
      <CheckInPage back={back} botName={NAME} off={null} setting={check()} />
    ),
    says: /Next check .*It looks on its own/,
  },
  "a Bot's Proactivity": {
    draw: () => <ProactivityTab agent={AGENT} />,
    says: /Looks every hour.*Wakes it when this happens/,
  },
  "the way to a Bot's Proactivity": {
    draw: () => <ProactivityPointer agentId={BOT} />,
    says: /Proactive\. /,
  },
  "a Bot's activity": {
    draw: () => <BotActivitySections agentId={BOT} />,
    says: /due in/,
  },
  "the Chief of Staff's status": {
    draw: () => <StatusLine chief={chief() as never} />,
    says: /Next at/,
  },
  "the Chief of Staff's schedule": {
    draw: () => <ChiefOfStaffScheduleScreen />,
    says: /Next look(Today|Tomorrow|\w+day)/,
  },
  "when the Chief of Staff looks": {
    draw: () => <WhenItLooksSection chief={chief() as never} off={null} />,
    says: /It looks on its schedule.*Next: .*Next: /,
  },
  "the switch for every Bot's proactivity": {
    draw: () => <CheckInsSection />,
    says: /On\. Your Chief of Staff looks/,
  },
  "a Bot's routines and triggers under Bot admin": {
    draw: () => <BotRoutinesAndTriggers botId={BOT} />,
    says: /Next run .*Listening/,
  },
  "a Bot's routines in a conversation": {
    draw: () => (
      <ManageBotRoutinesCard
        args={{ action: "list" }}
        output={{ items: [adminItem({})] }}
        state="done"
        tool="manage_bot_routines"
      />
    ),
    says: /Next run/,
  },
  "the Chief of Staff in a conversation": {
    draw: () => (
      <ManageChiefOfStaffCard
        args={{ action: "status" }}
        output={{ action: "status", off: null, chiefOfStaff: chief() }}
        state="done"
        tool="manage_chief_of_staff"
      />
    ),
    says: /Next look(Today|Tomorrow|\w+day)/,
  },
  "what wakes a Bot in a conversation": {
    draw: () => <WakeUpRow wakeUp={wakeUp as never} />,
    says: /Wakes it when this happens/,
  },
  "a Bot's activity in a conversation": {
    draw: () => (
      <ActivityCard
        asked={{ action: "bot" }}
        result={
          {
            action: "bot",
            work: {
              inProgress: [],
              scheduled: [
                {
                  title: "Ask how it went",
                  status: "due",
                  when: next,
                  needsYou: false,
                },
              ],
              onDemand: [],
              completed: [],
            },
          } as never
        }
        state="done"
      />
    ),
    says: /due in/,
  },
};

/** What a surface would say of work to come: "Next run tomorrow", "Due", "It runs on its schedule". */
const PROMISES =
  /Next (run|check|at|look)|Next:|\bnext (in|tomorrow)|\bdue\b|Due\b|Looks (every|on)|Chief of Staff looks|It runs|It looks on|Starts it on|start it\.|Listening|Proactive\. |\bActs\b|Wakes it when/;
/** A label over a time ("Next run"), with the words that stand in place of the time, promises nothing. */
const withoutHeldLabels = (text: string) =>
  text.replaceAll(/Next (run|look)Not while OpenBot is read-only/g, "");

async function open(screen: ReactNode) {
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => (
          <BillingLayer>
            {screen}
            <CardNeededDialog />
          </BillingLayer>
        ),
      }),
    ]),
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  if (locked) await view.findByRole("complementary", { name: "Payment" });
  return view;
}

/** Every read has its answer: one this server doesn't serve is asked for again later, and says nothing. */
const answered = () =>
  waitFor(() =>
    expect(
      queryClient.isFetching({
        predicate: (query) => query.state.fetchFailureCount === 0,
      }),
    ).toBe(0),
  );

async function pay() {
  locked = false;
  await act(() =>
    queryClient.invalidateQueries({ queryKey: ["licence", "billing"] }),
  );
}

test.each(Object.entries(SURFACES))(
  "%s promises no run while OpenBot is read-only, and says when again once it is paid for",
  async (_name, { draw, says }) => {
    const view = await open(<section aria-label="Surface">{draw()}</section>);
    const said = () =>
      view.getByRole("region", { name: "Surface" }).textContent ?? "";
    await waitFor(() => expect(said()).toMatch(/read-only/));
    // Everything it reads has landed: a line that comes later is held to it too.
    await answered();
    expect(withoutHeldLabels(said())).not.toMatch(PROMISES);

    await pay();
    await waitFor(() => expect(said()).toMatch(says));
    expect(said()).not.toMatch(/read-only/);
  },
);

test.each(Object.entries(SURFACES))(
  "%s says nothing is due where the next time held has gone by",
  async (_name, { draw }) => {
    next = inHours(-20);
    const view = await open(<section aria-label="Surface">{draw()}</section>);
    const said = () =>
      view.getByRole("region", { name: "Surface" }).textContent ?? "";
    await waitFor(() => expect(said()).toMatch(/read-only/));
    await answered();
    expect(withoutHeldLabels(said())).not.toMatch(PROMISES);
  },
);

test("a row that is on keeps its switch on, and is marked held until OpenBot is paid for", async () => {
  const row = SURFACES["a routine's row"];
  const view = await open(row?.draw());
  await waitFor(() =>
    expect(view.container.querySelector("[data-held]")).not.toBeNull(),
  );
  expect(view.getByRole("switch").getAttribute("aria-checked")).toBe("true");
  await pay();
  await waitFor(() =>
    expect(view.container.querySelector("[data-held]")).toBeNull(),
  );
});

test.each([
  [
    "a goal's schedule",
    () => <GoalPage back={back} goal={goal} routines={[goalRoutine(on)]} />,
    /^Start it/,
  ],
  [
    "a goal's trigger",
    () => <GoalPage back={back} goal={goal} routines={[]} />,
    /^Run on this/,
  ],
  [
    "a Bot's proactivity",
    () => <ProactivityTab agent={AGENT} />,
    /^Proactive$/,
  ],
] as const)(
  "%s can be turned off while read-only, and not on",
  async (_what, screen, name) => {
    on = false;
    const off = await open(screen());
    fireEvent.click(await off.findByRole("switch", { name }));
    const why = within(await off.findByRole("dialog"));
    why.getByRole("link", { name: "Update your card" });
    expect(writes).toEqual([]);
    fireEvent.click(why.getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(off.queryByRole("dialog")).toBeNull());
    cleanup();
    queryClient.removeQueries({
      predicate: ({ queryKey }) => queryKey[0] !== "deployment",
    });

    on = true;
    const running = await open(screen());
    fireEvent.click(await running.findByRole("switch", { name }));
    await waitFor(() => expect(writes).toHaveLength(1));
  },
);

/** Readers of a next time that say none of it to a person, and why. */
const SAYS_NOTHING: Record<string, string> = {
  "lib/bot-lifecycle/activity-groups.ts": "puts rows in order",
  "lib/routines/by-bot.ts":
    "puts rows in order; its words are asked for only by a row that isn't held",
  "components/settings-tools/manage-bot-routines-card.tsx":
    "reads the card's answer; `statusLine` says it",
};

test("whatever reads a next time asks whether OpenBot is read-only", async () => {
  const src = join(import.meta.dir, "../src");
  const readers: string[] = [];
  const unasked: string[] = [];
  for await (const file of new Glob("**/*.{ts,tsx}").scan(src)) {
    if (file.startsWith("lib/api/generated/")) continue;
    const text = (await Bun.file(join(src, file)).text())
      .replaceAll(/\/\*[\s\S]*?\*\//g, "")
      .replaceAll(/^\s*\/\/.*$/gm, "")
      .replaceAll(/^import [\s\S]*?;$/gm, "");
    if (!/\.(nextRunAt|nextSweepAt|nextAt)\b/.test(text)) continue;
    readers.push(file);
    if (!/\breadOnly\b|\buseReadOnly\(|\bblocked\b/.test(text))
      if (!(file in SAYS_NOTHING)) unasked.push(file);
  }
  expect(unasked).toEqual([]);
  expect(readers.length).toBeGreaterThan(8);
  // A reason given for a file that reads none is out of date.
  for (const file of Object.keys(SAYS_NOTHING)) expect(readers).toContain(file);
});
