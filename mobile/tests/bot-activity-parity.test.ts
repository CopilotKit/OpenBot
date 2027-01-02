/**
 * A Bot's Activity on the phone (../src/bot-activity.ts) lists what the web app's Activity page lists, in the same
 * groups and order (app/src/lib/bot-lifecycle/activity-groups.ts), and its row says the same line
 * (app/src/components/bot-profile/activity.tsx), on what getBotActivity and listTasks really send: routines, goals and
 * their queued runs, hand-offs, follow-ups, questions and approvals (some inside a task's own conversation), and tasks
 * in every status, one the person stopped and one OpenBot stopped among them.
 */
import { expect, test } from "bun:test";
import { activitySummary as webActivitySummary } from "../../app/src/components/bot-profile/activity";
import {
  ACTIVITY_GROUPS as WEB_ACTIVITY_GROUPS,
  groupActivity as webGroupActivity,
  isRoutine as webIsRoutine,
} from "../../app/src/lib/bot-lifecycle/activity-groups";
import type { ListedTask } from "../../app/src/lib/tasks/groups";
import { stoppedByYou as sharedStoppedByYou } from "../../shared/job-end";
import type {
  BotActivity,
  BotActivityItem,
  Task,
} from "../src/api/generated/model";
import {
  ACTIVITY_GROUPS,
  activitySummary,
  groupActivity,
  isRoutine,
  stoppedByYou,
} from "../src/bot-activity";

const item = (
  id: string,
  kind: BotActivityItem["kind"],
  at: string,
  extra: Partial<BotActivityItem> = {},
): BotActivityItem => ({
  id,
  kind,
  title: id,
  detail: null,
  status: "running",
  at,
  channelId: null,
  needsYou: false,
  stoppable: false,
  cancellable: false,
  ...extra,
});

const task = (
  id: string,
  status: string,
  updatedAt: string,
  extra: Partial<Task> = {},
): Task =>
  ({
    id,
    botId: "research",
    conversationId: `conv-${id}`,
    threadId: `thread-${id}`,
    title: id,
    why: null,
    origin: "delegated",
    suggestionId: null,
    sourceApp: null,
    sourceLink: null,
    originConversationId: "main-research",
    status,
    failure: null,
    failedAt: null,
    next: null,
    resolvedAt: null,
    createdAt: "2026-12-30T08:00:00.000Z",
    updatedAt,
    ...extra,
  }) as Task;

/** The same task as the web app lists it: its conversation by the web's name, with its status as read. */
const listed = (one: Task): ListedTask => ({
  task: { ...one, channelId: one.conversationId } as never,
  status: one.status,
});

const TASKS: Task[] = [
  task("asks", "needs_input", "2026-12-31T10:05:00.000Z"),
  task("works", "working", "2026-12-31T10:20:00.000Z"),
  task("stopped-by-you", "failed", "2026-12-31T09:00:00.000Z", {
    stoppedAt: "2026-12-31T09:00:00.000Z",
  }),
  task("failed", "failed", "2026-12-31T08:30:00.000Z", {
    failure: "The page didn't load.",
  }),
  task("stopped-by-openbot", "stopped", "2026-12-31T08:00:00.000Z", {
    stopReason: "step_limit" as never,
  }),
  task("reviewed", "ready_for_review", "2026-12-30T18:00:00.000Z"),
  task("resolved", "resolved", "2026-12-30T17:00:00.000Z"),
  task("newer-status", "archived_elsewhere", "2026-12-30T16:00:00.000Z"),
];

const ACTIVITY: BotActivity = {
  inProgress: [
    // Asked inside a task's own conversation: that task needing the person, listed once, as the task.
    item("question:1", "question", "2026-12-31T10:06:00.000Z", {
      channelId: "conv-asks",
      needsYou: true,
      status: "waiting for you",
    }),
    item("approval:2", "approval", "2026-12-31T10:10:00.000Z", {
      channelId: "conv-elsewhere",
      needsYou: true,
      status: "waiting for you",
    }),
    item("handoff:3", "handoff", "2026-12-31T10:15:00.000Z", {
      stoppable: true,
    }),
    item("follow-up:4", "follow_up", "2026-12-31T07:00:00.000Z", {
      status: "failed",
    }),
  ],
  scheduled: [
    item("routine:weekly", "routine", "2027-01-04T09:00:00.000Z", {
      status: "scheduled",
    }),
    item(
      "responsibility:inbox-zero",
      "responsibility",
      "2027-01-02T08:00:00.000Z",
      {
        status: "scheduled",
      },
    ),
    item(
      "responsibility-run:inbox-zero:7",
      "responsibility",
      "2027-01-01T12:00:00.000Z",
      { status: "queued" },
    ),
    item("follow-up:5", "follow_up", "2027-01-01T15:00:00.000Z", {
      status: "scheduled",
      cancellable: true,
    }),
  ],
  onDemand: [
    item(
      "responsibility:quarterly",
      "responsibility",
      "2026-11-01T00:00:00.000Z",
      {
        status: "on demand",
      },
    ),
  ],
  completed: [
    item("handoff:done", "handoff", "2026-12-30T12:00:00.000Z", {
      status: "done",
    }),
    item("handoff:failed", "handoff", "2026-12-30T11:00:00.000Z", {
      status: "failed",
    }),
    item("routine-run:stopped", "routine", "2026-12-30T10:00:00.000Z", {
      status: "stopped",
    }),
  ],
};

const shape = (
  groups: readonly { id: string; title: string; entries: { key: string }[] }[],
) =>
  groups.map((group) => ({
    id: group.id,
    title: group.title,
    keys: group.entries.map((entry) => entry.key),
  }));

test("the groups, their titles and their order are the web app's", () => {
  expect(ACTIVITY_GROUPS).toEqual(WEB_ACTIVITY_GROUPS);
});

test("what counts as a routine is the web app's rule", () => {
  for (const one of [
    ...ACTIVITY.scheduled,
    ...ACTIVITY.onDemand,
    ...ACTIVITY.inProgress,
  ])
    expect(isRoutine(one)).toBe(webIsRoutine(one));
});

test("a Bot's activity and tasks land in the web app's groups, in its order", () => {
  const phone = groupActivity({ activity: ACTIVITY, tasks: TASKS });
  const web = webGroupActivity({
    activity: ACTIVITY,
    tasks: TASKS.map(listed),
  });
  expect(shape(phone)).toEqual(shape(web));
  // Nothing but activity, as a Bot with no tasks of the person's shows it.
  expect(shape(groupActivity({ activity: ACTIVITY, tasks: [] }))).toEqual(
    shape(webGroupActivity({ activity: ACTIVITY, tasks: [] })),
  );
});

test("the Activity row says the web app's line", () => {
  const empty: BotActivity = {
    inProgress: [],
    scheduled: [],
    onDemand: [],
    completed: [],
  };
  const onlyDone: BotActivity = { ...empty, completed: ACTIVITY.completed };
  for (const [activity, tasks] of [
    [ACTIVITY, TASKS],
    [ACTIVITY, []],
    [empty, []],
    [onlyDone, []],
    [empty, [TASKS[6] as Task]],
  ] as const) {
    const phone = activitySummary(activity, groupActivity({ activity, tasks }));
    expect(phone).toBe(
      webActivitySummary(
        activity,
        webGroupActivity({ activity, tasks: tasks.map(listed) }),
      ),
    );
  }
});

test("a task the person stopped reads Stopped by the web app's rule, from a server that doesn't say the job's state", () => {
  for (const one of TASKS)
    expect(stoppedByYou(one)).toBe(sharedStoppedByYou(one));
});

/** A server that says the job's state, where it and the older fields part. */
const SAID_STATE: Task[] = [
  // Stopped by the person, as the job's state says, though no stop time was kept.
  task("stopped-state", "ready_for_review", "2026-12-31T11:00:00.000Z", {
    stoppedAt: null,
    jobState: "stopped",
  }),
  // A failure, as the job's state says, though a stop time is still there.
  task("failed-state", "failed", "2026-12-31T11:05:00.000Z", {
    stoppedAt: "2026-12-31T11:00:00.000Z",
    jobState: "failed",
  }),
];

// Known difference: the web is the reference; see the phonecopies report.
test.failing("a server that says the job's state decides whether the person stopped it, as in the web app", () => {
  for (const one of SAID_STATE)
    expect(stoppedByYou(one)).toBe(sharedStoppedByYou(one));
  expect(
    shape(groupActivity({ activity: ACTIVITY, tasks: SAID_STATE })),
  ).toEqual(
    shape(
      webGroupActivity({ activity: ACTIVITY, tasks: SAID_STATE.map(listed) }),
    ),
  );
});
