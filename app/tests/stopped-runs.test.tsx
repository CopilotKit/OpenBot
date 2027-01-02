import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { GoalPage } from "@/components/responsibilities/goal-page";
import { RoutineRoutePage } from "@/components/routines/routine-page";
import { LastRunChip, RoutineRuns } from "@/components/routines/routine-runs";
import { TaskBoardRow, TaskRow } from "@/components/tasks/task-row";
import { groupActivity } from "@/lib/bot-lifecycle/activity-groups";
import { OLD_COORDINATOR_WORDS } from "@/lib/inbox/old-design-words";
import { rowFact } from "@/lib/routines/by-bot";
import type { RoutineRecord } from "@/lib/routines/queries";
import { stoppedLabel } from "@/lib/run-stop";
import { orderTasks, waitsOnYou } from "@/lib/tasks/groups";
import type { BotTask } from "@/lib/tasks/queries";
import { queryClient } from "@/query-client";
import { answerBotsList } from "./bots-api";
import {
  goalRunsPath,
  pathOf,
  ROUTINES_PATH,
  routineRunsPath,
} from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A run OpenBot stopped before its Bot finished: at the step limit of a run nobody watches, or
 * because the Bot kept repeating itself. The server answers it as `status: "stopped"` with a
 * `stopReason` and its own sentence (`error` on a routine's run, `failure` on a task).
 *
 * FOUND IN THE PRODUCT: a routine run stopped at the 100-step limit, which left 150 of 250 shelves
 * uncounted, read a green "Succeeded" under Runs. Every place that shows how a run went says it
 * stopped, says why, and never draws it as a success or as a failure.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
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

const STOPPED_WHY =
  "OpenBot stopped this run at the step limit. Reply in its conversation to carry it on.";

const ROUTINE: RoutineRecord = {
  id: "routine-1",
  botId: "stock-desk",
  schedule: "Weekdays at 09:00",
  cron: "0 9 * * 1-5",
  timezone: "Europe/Madrid",
  instruction: "Count every shelf in the warehouse",
  title: "Shelf count",
  conversation: {
    id: "conversation-1",
    name: "Stock Desk",
    title: "Shelves",
    gone: false,
  },
  enabled: true,
  nextRunAt: "2099-01-01T08:00:00.000Z",
  lastRun: {
    status: "stopped",
    stopReason: "step_limit",
    at: new Date(Date.now() - 5 * 60_000).toISOString(),
  },
  goalId: null,
  createdAt: "2026-11-01T09:00:00.000Z",
};

const RUNS = [
  {
    id: "run-stopped",
    status: "stopped",
    stopReason: "step_limit",
    startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    finishedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    error: STOPPED_WHY,
    source: "schedule",
  },
  {
    id: "run-repeating",
    status: "stopped",
    stopReason: "repeating",
    startedAt: new Date(Date.now() - 26 * 3_600_000).toISOString(),
    finishedAt: new Date(Date.now() - 26 * 3_600_000).toISOString(),
    error: "OpenBot stopped this run because the Bot kept repeating itself.",
    source: "schedule",
  },
  {
    // A reason a newer server sends that this app doesn't know: still a stop.
    id: "run-newer",
    status: "stopped",
    stopReason: "out_of_time",
    startedAt: new Date(Date.now() - 50 * 3_600_000).toISOString(),
    finishedAt: new Date(Date.now() - 50 * 3_600_000).toISOString(),
    error: null,
    source: "schedule",
  },
  {
    id: "run-ok",
    status: "succeeded",
    stopReason: null,
    startedAt: new Date(Date.now() - 74 * 3_600_000).toISOString(),
    finishedAt: new Date(Date.now() - 74 * 3_600_000).toISOString(),
    error: null,
    source: "schedule",
  },
];

/** The server: one routine whose runs are the ones above, as the API answers them. */
function serving() {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input);
    if (path === routineRunsPath(ROUTINE.id))
      return Response.json({ runs: RUNS, nextCursor: null });
    if (path === ROUTINES_PATH)
      return Response.json({ routines: [ROUTINE], nextCursor: null });
    const bots = answerBotsList(path, init, {
      visible: [
        { id: "stock-desk", name: "Stock Desk", avatarSeed: "stock-desk" },
      ],
      hidden: [],
    });
    if (bots) return bots;
    return Response.json({});
  }) as unknown as typeof fetch;
}

function inRouter(node: ReactNode, at = "/") {
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [at] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: at,
        component: () => node,
      }),
    ]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("a routine's Runs say a stopped run stopped and why, never Succeeded, and in no success or failure color", async () => {
  serving();
  const view = inRouter(
    <RoutineRoutePage routineId={ROUTINE.id} />,
    `/routines/schedules/${ROUTINE.id}`,
  );
  const runs = (await view.findByRole("heading", { name: "Runs" })).closest(
    "section",
  ) as HTMLElement;
  await within(runs).findByText(STOPPED_WHY);

  const stopped = [
    ...runs.querySelectorAll<HTMLElement>('[data-run-status="stopped"]'),
  ];
  expect(stopped).toHaveLength(3);
  // Each stopped run has a status title, drawn in the tone of what needs the person.
  const titles = stopped.map(
    (row) => row.querySelector('[data-slot="item-title"]') as HTMLElement,
  );
  for (const title of titles) {
    expect(title).toBeTruthy();
    expect(title.className).toContain("text-warning");
    expect(title.className).not.toContain("text-success");
    expect(title.className).not.toContain("text-destructive");
    expect(title.textContent).not.toBe("Succeeded");
    expect(title.textContent).toMatch(/^Stopped/);
  }
  // Each says why in its own words: the step limit, the repeating, and a plain stop.
  expect(new Set(titles.map((title) => title.textContent)).size).toBe(3);
  // The server's sentence is under the stop it explains.
  expect(
    within(runs)
      .getByText(STOPPED_WHY)
      .closest("[data-run-status]")
      ?.getAttribute("data-run-status"),
  ).toBe("stopped");
  // Only the run that worked says Succeeded.
  expect(within(runs).getAllByText("Succeeded")).toHaveLength(1);
  expect(
    runs.querySelector('[data-run-status="succeeded"]')?.textContent,
  ).toContain("Succeeded");

  // The page's last run says it stopped, in the same tone, never "Ran".
  const details = (
    await view.findByRole("heading", { name: "Details" })
  ).closest("section") as HTMLElement;
  const last = within(details).getByText(/^Stopped /);
  expect(last.className).toContain("text-warning");
  expect(details.textContent).not.toMatch(/Ran \d|Ran just/);
});

test("a goal's schedule history (the run list goals share) says a stopped run stopped, never Succeeded", async () => {
  serving();
  const view = inRouter(<RoutineRuns routine={ROUTINE} />);
  await view.findByText(STOPPED_WHY);
  const stopped = [
    ...view.container.querySelectorAll<HTMLElement>(
      '[data-run-status="stopped"]',
    ),
  ];
  expect(stopped).toHaveLength(3);
  for (const row of stopped) {
    expect(row.textContent).toMatch(/^Stopped/);
    expect(row.textContent).not.toContain("Succeeded");
    expect(row.querySelector(".bg-warning")).toBeTruthy();
    expect(row.querySelector(".bg-success")).toBeNull();
  }
});

test("on the Routines page a routine whose last run was stopped is a row worth stopping for", () => {
  const fact = rowFact(
    {
      kind: "routine",
      id: ROUTINE.id,
      agentId: ROUTINE.botId,
      routine: ROUTINE,
    },
    null,
    OLD_COORDINATOR_WORDS,
  );
  expect(fact.tone).toBe("warning");
  expect(fact.text).toMatch(/^Stopped /);
});

/*
 * A run that waits on the person: one nobody was watching that paused at its step limit to ask them
 * whether to keep going (backend toolkit run-pause.ts), or one waiting on an approval. The server
 * answers its routine's last run as `status: "waiting"`.
 *
 * FOUND IN THE PRODUCT (2026-12-11, the run-guard journey): such a routine's Last run read
 * "Finished 2 minutes ago", and the Routines page and a Bot's routines said nothing of it, so nobody
 * knew it was waiting on them.
 */
const WAITING_ROUTINE: RoutineRecord = {
  ...ROUTINE,
  id: "routine-waiting",
  lastRun: {
    status: "waiting",
    stopReason: null,
    at: new Date(Date.now() - 2 * 60_000).toISOString(),
  },
};

test("a routine whose last run waits on the person says so wherever its last run is shown, never Finished", async () => {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input);
    if (path === routineRunsPath(WAITING_ROUTINE.id))
      return Response.json({
        runs: [
          {
            id: "run-waiting",
            status: "waiting",
            stopReason: null,
            startedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
            finishedAt: new Date(Date.now() - 2 * 60_000).toISOString(),
            error: null,
            source: "run_now",
          },
        ],
        nextCursor: null,
      });
    if (path === ROUTINES_PATH)
      return Response.json({ routines: [WAITING_ROUTINE], nextCursor: null });
    const bots = answerBotsList(path, init, {
      visible: [
        { id: "stock-desk", name: "Stock Desk", avatarSeed: "stock-desk" },
      ],
      hidden: [],
    });
    if (bots) return bots;
    return Response.json({});
  }) as unknown as typeof fetch;

  // Its page: the run reads waiting, and so does its Last run, in the tone of what needs the person.
  const view = inRouter(
    <RoutineRoutePage routineId={WAITING_ROUTINE.id} />,
    `/routines/schedules/${WAITING_ROUTINE.id}`,
  );
  const runs = (await view.findByRole("heading", { name: "Runs" })).closest(
    "section",
  ) as HTMLElement;
  await waitFor(() =>
    expect(runs.querySelector('[data-run-status="waiting"]')).toBeTruthy(),
  );
  const details = (
    await view.findByRole("heading", { name: "Details" })
  ).closest("section") as HTMLElement;
  const last = within(details).getByText("Waiting for you");
  expect(last.className).toContain("text-warning");
  expect(details.textContent).not.toMatch(/Finished|Ran \d|Ran just/);
  cleanup();

  // A goal's schedule chip says the same.
  const chip = inRouter(<LastRunChip lastRun={WAITING_ROUTINE.lastRun} />);
  const said = await chip.findByText("Waiting for you");
  expect(said.closest("span")?.className).toContain("text-warning");
  expect(chip.container.textContent).not.toContain("Finished");

  // On the Routines page and a Bot's routines it is a row worth stopping for.
  const fact = rowFact(
    {
      kind: "routine",
      id: WAITING_ROUTINE.id,
      agentId: WAITING_ROUTINE.botId,
      routine: WAITING_ROUTINE,
    },
    null,
    OLD_COORDINATOR_WORDS,
  );
  expect(fact.tone).toBe("warning");
  expect(fact.text).toBe("Waiting for you");
});

const now = new Date().toISOString();
const task = (status: string, rest: Partial<BotTask> = {}): BotTask => ({
  id: `task_${status}`,
  agentId: "stock-desk",
  channelId: `channel_${status}`,
  threadId: `thread_${status}`,
  title: `Count the ${status} shelves`,
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originChannelId: null,
  status,
  failure: null,
  failedAt: null,
  next: null,
  resolvedAt: null,
  createdAt: now,
  updatedAt: now,
  ...rest,
});

const STOPPED_TASK = task("stopped", {
  stopReason: "step_limit",
  failure: "OpenBot stopped it at the step limit. Reply to carry it on",
});

test("a task OpenBot stopped waits on the person: listed with what to act on, never Done, never Failed", async () => {
  expect(waitsOnYou("stopped")).toBe(true);
  const listed = orderTasks(
    [task("working"), STOPPED_TASK, task("resolved")],
    () => false,
    Date.now(),
  );
  expect(listed.map((each) => each.status)).toEqual([
    "stopped",
    "working",
    "resolved",
  ]);

  const view = inRouter(
    <>
      <div data-row="row">
        <TaskRow
          botName="Stock Desk"
          listed={{ task: STOPPED_TASK, status: STOPPED_TASK.status }}
        />
      </div>
      <div data-row="board">
        <TaskBoardRow
          listed={{ task: STOPPED_TASK, status: STOPPED_TASK.status }}
        />
      </div>
    </>,
  );
  await view.findAllByText("Count the stopped shelves");
  const row = view.container.querySelector(
    '[data-row="row"] [data-task-state]',
  ) as HTMLElement;
  // Not the person's own stop, and not a failure.
  expect(row.dataset.taskState).toBe("stopped_short");
  expect(row.textContent).not.toContain("Couldn't finish");
  expect(row.textContent).not.toContain("Done");
  expect(row.textContent).toContain(
    "OpenBot stopped it at the step limit. Reply to carry it on.",
  );
  // Open leads: a reply in its conversation carries it on. Never Try again, which starts over.
  const open = within(row).getByRole("button", { name: /^Open / });
  expect(open.getAttribute("href")).toBe("/channel/channel_stopped");
  expect(within(row).queryByRole("button", { name: /^Try again / })).toBeNull();

  const board = view.container.querySelector(
    '[data-row="board"] [data-task-state]',
  ) as HTMLElement;
  expect(board.dataset.taskState).toBe("stopped_short");
  expect(board.textContent).not.toContain("Couldn't finish");
  // The card's icon for it on every row, never the stop square that read as an empty checkbox.
  for (const each of [row, board]) {
    expect(each.querySelector(".icon-player-pause-circle")).not.toBeNull();
    expect(each.querySelector(".icon-player-stop")).toBeNull();
  }
});

/*
 * FOUND IN THE PRODUCT (2026-12-09): a goal's stopped run read its reason, the Bot's reply, and then
 * OpenBot's note on the stop again, and the goal's Last result ended with the note too. The server
 * this app answers for a year took OpenBot's note (a message of its own in the conversation) in with
 * the run's reply. The note and the run's `error` open with the same sentence and go on to
 * different ways on, as the server writes them.
 */
const NOTE =
  "OpenBot stopped this run because the Bot's last steps kept turning up nothing new. What it found is above. To carry on, reply here with what to try differently, or ask it to carry on.";
const STOP_ERROR =
  "OpenBot stopped this run because the Bot's last steps kept turning up nothing new. Open its conversation and reply with what to try differently.";
const FOUND = "Door report: the door read closed every time I checked.";

test("a goal's stopped run says its stop once, above its reply, and its last result doesn't end with the stop", async () => {
  const goalRuns = [
    {
      id: "goal-run-stopped",
      status: "stopped",
      stopReason: "no_progress",
      replyText: `${FOUND}\n\n${NOTE}`,
      error: STOP_ERROR,
      waiting: null,
      startedAt: now,
      finishedAt: now,
      createdAt: now,
    },
    {
      // A reply that ends with a line of its own, on a run that wasn't stopped: left as it is.
      id: "goal-run-ok",
      status: "succeeded",
      stopReason: null,
      replyText: `${FOUND}\n\nOpenBot stopped this run because it was told to.`,
      error: null,
      waiting: null,
      startedAt: now,
      finishedAt: now,
      createdAt: now,
    },
  ];
  global.fetch = (async (input: RequestInfo | URL) => {
    const path = pathOf(input);
    if (path === goalRunsPath("goal-1"))
      return Response.json({ runs: goalRuns, nextCursor: null });
    return Response.json({ triggers: [], runs: [], nextCursor: null });
  }) as unknown as typeof fetch;
  const view = inRouter(
    <GoalPage
      back={{ to: "/" }}
      goal={{
        id: "goal-1",
        botId: "stock-desk",
        conversationId: "conversation-1",
        threadId: "thread-1",
        title: "Check the door",
        instruction: "Check the stockroom door.",
        successCriteria: "The door is closed.",
        status: "active",
        progress: "",
        lastResult: `${FOUND}\n\n${NOTE}`,
        subscriptions: [],
        recurring: false,
        endsWhenMet: false,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      }}
      routines={[]}
    />,
  );
  const runs = (await view.findByRole("heading", { name: "Runs" })).closest(
    "section",
  ) as HTMLElement;
  const stopped = (await waitFor(() => {
    const row = runs.querySelector('[data-run-status="stopped"]');
    expect(row).toBeTruthy();
    return row;
  })) as HTMLElement;
  // The stop is said once, by the run's own sentence, and the reply under it is what the Bot found.
  expect(stopped.querySelector('[data-slot="run-reason"]')?.textContent).toBe(
    STOP_ERROR,
  );
  expect(
    stopped.querySelector('[data-slot="run-reply"]')?.textContent?.trim(),
  ).toBe(FOUND);
  expect(stopped.textContent?.split("OpenBot stopped this run")).toHaveLength(
    2,
  );
  // A run that wasn't stopped keeps every line of its reply.
  expect(
    runs.querySelector('[data-run-status="succeeded"] [data-slot="run-reply"]')
      ?.textContent,
  ).toContain("OpenBot stopped this run because it was told to.");

  // The goal's last result is what the Bot found, with no stop at its end.
  const standing = (
    await view.findByRole("heading", { name: "Where it stands" })
  ).closest("section") as HTMLElement;
  await waitFor(() =>
    expect(standing.textContent).not.toContain("OpenBot stopped this run"),
  );
  expect(standing.textContent).toContain(FOUND);
});

test("a stop for each reason says its own reason, so the words agree with the sentence under them", () => {
  const labels = (
    ["step_limit", "repeating", "no_progress", null] as const
  ).map((reason) => stoppedLabel(reason));
  expect(new Set(labels).size).toBe(4);
  for (const label of labels) expect(label).toMatch(/^Stopped/);
});

test("a Bot's Activity lists a run or a task OpenBot stopped under Stopped, never under Done", () => {
  const groups = groupActivity({
    activity: {
      inProgress: [],
      scheduled: [],
      completed: [
        {
          id: "routine-run:1",
          kind: "routine",
          title: "Shelf count",
          detail: null,
          status: "stopped",
          at: now,
          channelId: null,
          needsYou: false,
        },
      ],
    } as never,
    tasks: [{ task: STOPPED_TASK, status: "stopped" }],
  });
  const stopped = groups.find((group) => group.id === "stopped");
  expect(stopped?.entries.map((entry) => entry.key).sort()).toEqual([
    "item:routine-run:1",
    `task:${STOPPED_TASK.id}`,
  ]);
  expect(groups.find((group) => group.id === "done")).toBeUndefined();
});
