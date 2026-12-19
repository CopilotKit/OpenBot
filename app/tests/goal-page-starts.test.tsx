import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { environmentManager, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { GoalPage } from "@/components/responsibilities/goal-page";
import {
  type ResponsibilityRecord,
  triggersQueryOptions,
} from "@/lib/responsibilities";
import { describeEvent } from "@/lib/routines/events";
import type { RoutineRecord } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";
import {
  GOALS_PATH,
  pathOf,
  ROUTINES_PATH,
  routineRunsPath,
} from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

let wasServer = true;
beforeAll(() => {
  GlobalRegistrator.register();
  wasServer = environmentManager.isServer();
  environmentManager.setIsServer(() => false);
});
afterAll(async () => {
  await settleReactWork();
  environmentManager.setIsServer(() => wasServer);
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
const sent: { method: string; url: string; body: unknown }[] = [];

beforeEach(() => {
  queryClient.clear();
  sent.length = 0;
  global.fetch = Object.assign(
    async (path: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(path);
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        sent.push({
          method,
          url,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return Response.json({});
      }
      if (pathOf(url) === routineRunsPath("routine-1"))
        return Response.json({ runs: [scheduledRun], nextCursor: null });
      return Response.json({ triggers: [], runs: [], nextCursor: null });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
});

const goal: ResponsibilityRecord = {
  id: "goal-1",
  botId: "bot-1",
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
  createdAt: "2026-11-10T10:00:00Z",
  updatedAt: "2026-11-10T10:00:00Z",
  completedAt: null,
};

/** One firing of the goal's schedule, as the routine's runs list it. */
const scheduledRun = {
  id: "run-1",
  status: "failed",
  startedAt: "2026-11-10T09:00:00Z",
  finishedAt: "2026-11-10T09:01:00Z",
  error: "The queue couldn't be read.",
  source: "schedule",
};

const routine = (overrides: Partial<RoutineRecord> = {}): RoutineRecord => ({
  id: "routine-1",
  botId: "bot-1",
  schedule: "Weekdays at 09:00",
  cron: "0 9 * * 1-5",
  timezone: "UTC",
  instruction: "Check the queue.",
  title: null,
  conversation: { id: "c1", name: null, title: "Queue", gone: false },
  enabled: true,
  nextRunAt: "2999-01-01T09:00:00.000Z",
  lastRun: null,
  goalId: "goal-1",
  createdAt: "2026-11-10T08:00:00Z",
  ...overrides,
});

function open(
  /** Undefined: the Routines list couldn't read its routines. */
  routines: RoutineRecord[] | undefined,
  status: ResponsibilityRecord["status"] = "active",
  overrides: Partial<ResponsibilityRecord> = {},
) {
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => (
          <GoalPage
            back={{ to: "/" }}
            goal={{ ...goal, ...overrides, status }}
            routines={routines}
          />
        ),
      }),
    ]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** Resolves once the goal's triggers request has been answered, so nothing below reads a half-loaded page. */
async function triggersLoaded() {
  await waitFor(() =>
    expect(
      queryClient.getQueryState(triggersQueryOptions(goal.id).queryKey)?.status,
    ).toBe("success"),
  );
}

/** The line under the title, read only once the goal's triggers have loaded. */
async function header(view: ReturnType<typeof open>) {
  await triggersLoaded();
  const description = await view.findByText(/^Active · /);
  return description.textContent;
}

test("a goal started only by a schedule names the schedule in its header", async () => {
  const view = open([routine()]);
  expect(await header(view)).toBe("Active · Weekdays at 09:00");
  expect(view.queryByText(/Runs when asked/)).toBeNull();
});

test("a goal with no routines and no events still runs when asked", async () => {
  const view = open([]);
  expect(await header(view)).toBe("Active · Runs when asked");
});

test("a goal whose routines couldn't be read doesn't claim it runs when asked", async () => {
  const view = open(undefined);
  await triggersLoaded();
  // The line under the title says only its state.
  await waitFor(() =>
    expect(
      view
        .getByRole("heading", { level: 1 })
        .parentElement?.parentElement?.querySelector("p")?.textContent,
    ).toBe("Active"),
  );
  fireEvent.click(
    view.getByRole("button", { name: "Delete the goal Watch the queue" }),
  );
  // Schedules may run it that nobody could list, and a delete takes them with it.
  await view.findByText(
    "It stops for good, with its runs and any schedules that run it. You can't undo this.",
  );
});

test("a goal whose only schedule is off says the schedule is off", async () => {
  // An off schedule starts nothing, the same as on the Routines list, where the row says so too.
  const view = open([routine({ enabled: false })]);
  expect(await header(view)).toBe("Active · Schedule off");
});

test("the On row says schedules start it when the goal has them", async () => {
  const view = open([routine()]);
  await triggersLoaded();
  await view.findByText("Its schedules, events and triggers start it.");
});

test("the On row says events and triggers start it when the goal has no schedules", async () => {
  const view = open([]);
  await triggersLoaded();
  await view.findByText("Its events and triggers start it.");
});

test("the On row leaves schedules out when the only schedule is off", async () => {
  const view = open([routine({ enabled: false })]);
  expect(await header(view)).toBe("Active · Schedule off");
  await view.findByText("Its events and triggers start it.");
  expect(view.queryByText(/schedules, events/)).toBeNull();
});

test("a paused goal's schedule rows do not say they start it", async () => {
  const view = open([routine()], "paused");
  await triggersLoaded();
  await view.findByText("Paused · Nothing starts it until you resume it");
  await view.findByText(
    "Paused. Its schedules, events and triggers won't start it.",
  );
  await view.findByText("Starts it again when you resume it · UTC");
  expect(view.queryByText(/Starts it on a schedule/)).toBeNull();
});

test("an active goal's enabled schedule still starts it on a schedule", async () => {
  const view = open([routine()]);
  await triggersLoaded();
  await view.findByText("Starts it on a schedule · UTC");
  await view.findByText("Its schedules, events and triggers start it.");
});

test("switching a schedule off asks the server to switch that routine off", async () => {
  const view = open([routine()]);
  await triggersLoaded();
  fireEvent.click(
    view.getByRole("switch", { name: "Start it Weekdays at 09:00" }),
  );
  await waitFor(() =>
    expect(sent).toEqual([
      {
        method: "POST",
        url: `${ROUTINES_PATH}/routine-1/pause`,
        body: undefined,
      },
    ]),
  );
});

test("switching an off schedule on asks the server to switch it on", async () => {
  const view = open([routine({ enabled: false })]);
  await triggersLoaded();
  fireEvent.click(
    view.getByRole("switch", { name: "Start it Weekdays at 09:00" }),
  );
  await waitFor(() =>
    expect(sent).toEqual([
      {
        method: "POST",
        url: `${ROUTINES_PATH}/routine-1/resume`,
        body: undefined,
      },
    ]),
  );
});

test("deleting a schedule takes a second press", async () => {
  const view = open([routine()]);
  await triggersLoaded();
  fireEvent.click(
    view.getByRole("button", { name: "Delete the schedule Weekdays at 09:00" }),
  );
  // The first press only asks.
  expect(sent).toEqual([]);
  const confirm = await view.findByRole("button", {
    name: "Confirm deleting the schedule Weekdays at 09:00",
  });
  expect(confirm.textContent).toContain("Delete for good");
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(sent).toStrictEqual([
      {
        method: "DELETE",
        url: `${ROUTINES_PATH}/routine-1`,
        body: undefined,
      },
    ]),
  );
});

test("a refused change is said under the schedules", async () => {
  const answered = global.fetch;
  global.fetch = Object.assign(
    async (path: Parameters<typeof fetch>[0], init?: RequestInit) =>
      (init?.method ?? "GET") === "GET"
        ? answered(path, init)
        : Response.json(
            { error: "You have 20 routines switched on." },
            { status: 400 },
          ),
    { preconnect: originalFetch.preconnect },
  );
  const view = open([routine({ enabled: false })]);
  await triggersLoaded();
  fireEvent.click(
    view.getByRole("switch", { name: "Start it Weekdays at 09:00" }),
  );
  expect((await view.findByRole("alert")).textContent).toBe(
    "You have 20 routines switched on.",
  );
});

test("a long goal is a page of sections, not a dialog, with nothing started by opening it", async () => {
  const view = open([routine()], "active", {
    progress: Array.from({ length: 12 }, (_, i) => `Step ${i + 1} done.`).join(
      "\n\n",
    ),
    lastResult: "Line one.\n\nLine two.\n\nLine three.",
    subscriptions: [
      { source: "github", eventType: "issues.opened" },
      { source: "github", eventType: "check_run.completed" },
    ],
  });
  await triggersLoaded();
  // A dialog's scrolling body clipped its rounded sections on a short screen; a page has none.
  expect(view.queryByRole("dialog")).toBeNull();
  expect(view.getByRole("heading", { level: 1 }).textContent).toBe(
    "Watch the queue",
  );
  expect(
    view.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
  ).toEqual([
    "Details",
    "Where it stands",
    "Schedules",
    "Events",
    "Triggers",
    "Runs",
  ]);
  for (const name of [/Run now/, /Complete/, /Open conversation/])
    expect(view.getAllByText(name).length).toBeGreaterThan(0);
  // Each event in words, with the identifier it arrives with under it.
  expect(view.getByText("When a GitHub issue opens")).toBeTruthy();
  expect(view.getByText("GitHub check_run.completed")).toBeTruthy();
  // Opening it starts nothing and saves nothing.
  expect(sent).toEqual([]);
});

/*
 * FOUND IN DOGFOODING (18 Dec 2026), on Look now, and the same here: a goal's Run now greyed for the
 * request and then said nothing, though the server had started it. Now it answers as a routine's Run
 * now does: it started, and where to see it.
 */
test("Run now says the goal started, never nothing", async () => {
  const view = open([routine()]);
  await triggersLoaded();
  expect(view.queryByRole("status")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: /Run now/ }));
  await waitFor(() => expect(sent.map((one) => one.method)).toContain("POST"));
  expect(await view.findByRole("status")).toBeTruthy();
});

test("each schedule says how its last run went, and opens its history", async () => {
  const view = open([
    routine({ lastRun: { status: "failed", at: new Date().toISOString() } }),
  ]);
  await triggersLoaded();
  // The chip its own row on the Routines list had.
  await view.findByText(/^Failed /);
  const history = view.getByRole("button", {
    name: "Run history for the schedule Weekdays at 09:00",
  });
  expect(history.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(history);
  await view.findByText("The queue couldn't be read.");
  expect(view.getByText(/^Scheduled · /)).toBeTruthy();
  expect(history.getAttribute("aria-expanded")).toBe("true");
});

test("Delete, the last row of its actions, asks first, then deletes the goal", async () => {
  const view = open([routine()], "active");
  await triggersLoaded();
  fireEvent.click(
    view.getByRole("button", { name: "Delete the goal Watch the queue" }),
  );
  // The first press only asks.
  await view.findByText('Delete "Watch the queue"?');
  await view.findByText(
    "It stops for good, with its schedules and its runs. You can't undo this.",
  );
  expect(sent).toEqual([]);
  fireEvent.click(view.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent).toStrictEqual([
    { method: "DELETE", url: `${GOALS_PATH}/goal-1`, body: undefined },
  ]);
});

test("a refused delete is said in the confirmation, and the confirmation stays", async () => {
  const answered = global.fetch;
  global.fetch = Object.assign(
    async (path: Parameters<typeof fetch>[0], init?: RequestInit) =>
      (init?.method ?? "GET") === "GET"
        ? answered(path, init)
        : new Response(null, { status: 500 }),
    { preconnect: originalFetch.preconnect },
  );
  const view = open([], "active");
  await triggersLoaded();
  fireEvent.click(
    view.getByRole("button", { name: "Delete the goal Watch the queue" }),
  );
  await view.findByText(
    "It stops for good, with its runs. You can't undo this.",
  );
  fireEvent.click(view.getByRole("button", { name: "Delete" }));
  expect((await view.findByRole("alert")).textContent).toBe(
    "Couldn't delete the goal. Try again.",
  );
  expect(
    view.getByRole("dialog", { name: 'Delete "Watch the queue"?' }),
  ).toBeTruthy();
});

test("a goal whose routines couldn't be read says its schedules couldn't be loaded", async () => {
  // A failed read is not "no schedules": the section says so, and the On row leaves none out.
  const view = open(undefined);
  await triggersLoaded();
  await view.findByText(
    "Couldn't load this goal's schedules. Try again in a moment.",
  );
  await view.findByText("Its schedules, events and triggers start it.");
});

test("a completed goal's schedules have no switch, and say why", async () => {
  // Completing a goal switches its schedules off, and the server refuses to switch one back on.
  const view = open([routine({ enabled: false })], "completed");
  await triggersLoaded();
  await view.findByText(
    "The goal is completed, so this schedule won't start it again.",
  );
  expect(view.queryByRole("switch")).toBeNull();
  // What is left to do with it: its history, and Delete.
  expect(
    view.getByRole("button", {
      name: "Run history for the schedule Weekdays at 09:00",
    }),
  ).toBeTruthy();
  expect(
    view.getByRole("button", { name: "Delete the schedule Weekdays at 09:00" }),
  ).toBeTruthy();
});

test("the goal's switch and Delete are rows of its actions, not in the header", async () => {
  const view = open([routine()]);
  await triggersLoaded();
  const header = view.getByRole("heading", { level: 1 }).closest("header");
  expect(header?.querySelector('[role="switch"]')).toBeNull();
  const actions = view
    .getByRole("switch", { name: "On" })
    .closest('[data-slot="page-rows"]');
  const remove = view.getByRole("button", {
    name: "Delete the goal Watch the queue",
  });
  expect(remove.closest('[data-slot="page-rows"]')).toBe(actions);
  expect(actions?.lastElementChild).toBe(remove);
});

/*
 * FOUND 9 DECEMBER 2026: goals saved to wait on Connected app or Slack events said "When a Connected
 * app event arrives" as what starts them, and nothing ever sent one. Such a subscription is no
 * longer named as a start, and the goal's Events say what to do instead.
 */
test("an event nothing sends is not named as a start, and its row says what to do instead", async () => {
  const view = open([], "active", {
    subscriptions: [
      { source: "github", eventType: "issues.opened" },
      { source: "connector", eventType: "gmail.new_message" },
      { source: "slack", eventType: "message" },
    ],
  });
  // Only GitHub's event starts it.
  expect(await header(view)).toBe("Active · When a GitHub issue opens");
  await waitFor(() =>
    expect(neverStarting(view)).toEqual([
      "Connected app gmail.new_message",
      "Slack message",
    ]),
  );
  // Slack's row points at a trigger. The connected app's doesn't: no trigger fixes a wrong name.
  const warnings = eventRows(view).map((row) => row.warning ?? "");
  expect(warnings[2]).toMatch(/Slack trigger/);
  expect(warnings[1]).not.toMatch(/trigger/);
});

/*
 * Whether an event starts the goal is on its row as state, `data-starts` beside `data-event`, so the
 * end-to-end journeys read it from there and a change of words (#3510) can't break them. The rows
 * that say they never start it are exactly the rows marked so.
 */
test("each event's row carries whether it starts the goal, the state its words follow", async () => {
  const view = open([], "active", {
    subscriptions: [
      { source: "github", eventType: "issues.opened" },
      { source: "connector", eventType: "gmail.new_message" },
      { source: "connector", eventType: "GMAIL_NEW_GMAIL_MESSAGE" },
    ],
  });
  const marked = () =>
    [...view.container.querySelectorAll("[data-event]")].map((row) => [
      row.getAttribute("data-event"),
      row.getAttribute("data-starts"),
    ]);
  await waitFor(() =>
    expect(marked()).toEqual([
      ["github:issues.opened", "yes"],
      ["connector:gmail.new_message", "never"],
      ["connector:GMAIL_NEW_GMAIL_MESSAGE", "yes"],
    ]),
  );
  // The words follow the same state: only the row marked never says so.
  expect(eventRows(view).map((row) => row.warning !== null)).toEqual([
    false,
    true,
    false,
  ]);
});

/**
 * The goal's Events, each as its identifier and the line under it saying it never starts the goal,
 * when it has one.
 */
function eventRows(view: ReturnType<typeof open>) {
  const section = view
    .getByRole("heading", { level: 2, name: "Events" })
    .closest("section");
  return [
    ...(section?.querySelectorAll('[data-slot="item-content"]') ?? []),
  ].map((row) => {
    const lines = row.querySelectorAll('[data-slot="item-description"]');
    return {
      event: lines[0]?.textContent ?? "",
      warning: lines[1]?.textContent ?? null,
    };
  });
}

/** The identifier of each event whose row says it never starts the goal. */
function neverStarting(view: ReturnType<typeof open>): string[] {
  return eventRows(view)
    .filter((row) => row.warning !== null)
    .map((row) => row.event);
}

/*
 * FOUND 10 DECEMBER 2026: the server listens for a connected app's own events by trigger name, and
 * the goal's page still said in red, for every connected-app event, that OpenBot isn't sent them.
 * The two names below are what goals on OpenBot Cloud were saved with; neither names an event an app
 * sends. GMAIL_NEW_GMAIL_MESSAGE is Gmail's own.
 */
test("a connected app's event named by the app starts the goal, and one named any other way says it never will", async () => {
  const view = open([], "active", {
    subscriptions: [
      { source: "connector", eventType: "GMAIL_NEW_GMAIL_MESSAGE" },
      { source: "connector", eventType: "gmail.new_message" },
      {
        source: "connector",
        eventType: "an email arrives in the uc3m inbox",
      },
    ],
  });
  // The app's own event is what starts it, and the other two are not.
  expect(await header(view)).toBe(
    `Active · ${describeEvent({ source: "connector", eventType: "GMAIL_NEW_GMAIL_MESSAGE" })}`,
  );
  await waitFor(() =>
    expect(neverStarting(view)).toEqual([
      "Connected app gmail.new_message",
      "Connected app an email arrives in the uc3m inbox",
    ]),
  );
  // The way out is the goal's conversation, which the page opens.
  expect(view.getAllByText(/Open conversation/).length).toBeGreaterThan(0);
});
