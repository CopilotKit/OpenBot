import { expect, test } from "bun:test";
import type {
  MorningBrief,
  MorningBriefEntry,
  TaskListEntry,
} from "@/lib/api/generated/model";
import {
  groupBrief,
  groupOf,
  groupTasksList,
  standingFor,
  type TaskListGroup,
} from "@/lib/tasks-list/groups";
import {
  GetMorningBriefResponse,
  ListTaskListEntriesResponse,
} from "../src/lib/api/generated/tasks/tasks.zod";

/*
 * ONE PLACE FOR EVERY PIECE OF WORK. The morning brief, a look's card and the Tasks list must put the
 * same work in the same group, whatever it is and wherever it stands. Found in dogfooding (11 Dec
 * 2026): a brief named a task, the task's Bot then asked the person a question, and the Tasks list
 * showed the question under Needs you in the task's place while the brief put the task under Done,
 * "No longer on your list", because it looked the task up by the task's own id.
 *
 * The data is shaped as the server answers it (checked against the generated contract below): a
 * Tasks list with every kind in every state, a card a run is stopped on in a task and one outside any
 * task, and a brief that named each piece of work before it moved.
 */

const BOT = { id: "sales", name: "Sales", avatarSeed: null, role: "holder" };

function listed(
  given: Partial<TaskListEntry> & Pick<TaskListEntry, "id" | "kind">,
): TaskListEntry {
  return {
    sourceId: given.id.slice(given.id.indexOf(":") + 1),
    state: "needs_you",
    speed: "today",
    rank: 1,
    title: given.id,
    detail: null,
    ask: "decision",
    bots: [BOT],
    taskId: null,
    conversationId: `conv_${given.id.replace(":", "_")}`,
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: "2026-12-11T07:00:00Z",
    updatedAt: "2026-12-11T07:00:00Z",
    doneAt: given.state === "done" ? "2026-12-11T09:00:00Z" : null,
    ...given,
  };
}

/** The Tasks list as it stands now, ranked as the server ranks it. */
const LIST: TaskListEntry[] = [
  listed({ id: "item:i1", kind: "item", speed: "now" }),
  listed({
    id: "approval:a1",
    kind: "approval",
    ask: "approval",
    speed: "now",
  }),
  // Task t1's run asked the person a question: the list shows the question in the task's place.
  listed({
    id: "question:q1",
    kind: "question",
    ask: "question",
    speed: "now",
    taskId: "t1",
  }),
  // Task t2's run is stopped on a card in the task's own conversation: the task stays listed as
  // itself, needing the person's input.
  listed({ id: "task:t2", kind: "task", ask: "input", taskId: "t2" }),
  // Runs outside any task stopped on a card: an approval card, and one paused at its limit asking
  // whether to keep going. A card's id is opaque: its conversation's id and its call's.
  listed({
    id: "card:conv_launch:call_7",
    kind: "card",
    ask: "approval",
    speed: "now",
    conversationId: "conv_launch",
  }),
  listed({
    id: "card:conv_scan:call_1",
    kind: "card",
    ask: "question",
    speed: "now",
    conversationId: "conv_scan",
  }),
  listed({ id: "task:t3", kind: "task", ask: "retry", taskId: "t3" }),
  listed({ id: "handoff:h1", kind: "handoff", ask: "input" }),
  listed({
    id: "task:t4",
    kind: "task",
    state: "being_handled",
    ask: "working",
    waitingOn: "working",
    taskId: "t4",
  }),
  listed({
    id: "handoff:h2",
    kind: "handoff",
    state: "being_handled",
    ask: "waiting",
    waitingOn: "bot",
  }),
  listed({
    id: "task:t5",
    kind: "task",
    state: "done",
    ask: "working",
    taskId: "t5",
  }),
  listed({ id: "item:i2", kind: "item", state: "done" }),
].map((entry, index) => ({ ...entry, rank: index + 1 }));

const at = (id: string) => LIST.find((entry) => entry.id === id) ?? null;

/** One entry a brief named this morning, and what stands for that work on the list now. */
function named(entryId: string, current: TaskListEntry | null) {
  return {
    entryId,
    title: entryId,
    speed: "today",
    bots: [BOT],
    firstStep: null,
    current,
  } satisfies MorningBriefEntry;
}

/** The brief, as `getMorningBrief` answers it now, with each entry's `current` read by the rule. */
const BRIEF: MorningBrief = {
  id: "brief_1",
  botId: "cos",
  conversationId: "conv_cos",
  localDate: "2026-12-11",
  summary: "Two decisions, a question on the forecast, and Support is on it.",
  counts: { needsYou: 10, beingHandled: 2, done: 0, now: 5 },
  needsYou: [
    named("item:i1", at("item:i1")),
    named("approval:a1", at("approval:a1")),
    // Named as a task; its run has since asked the person a question.
    named("task:t1", at("question:q1")),
    // Named as a task; its run is stopped on a card in its own conversation.
    named("task:t2", at("task:t2")),
    named("card:conv_launch:call_7", at("card:conv_launch:call_7")),
    named("card:conv_scan:call_1", at("card:conv_scan:call_1")),
    named("task:t3", at("task:t3")),
    named("handoff:h1", at("handoff:h1")),
    // Read by the person since the brief.
    named("item:i2", at("item:i2")),
    // Cleared since: nothing on the list stands for it.
    named("task:t6", null),
  ],
  beingHandled: [
    named("task:t4", at("task:t4")),
    named("handoff:h2", at("handoff:h2")),
    // Finished since the brief.
    named("task:t5", at("task:t5")),
  ],
  createdAt: "2026-12-11T08:00:00Z",
};

test("the fixtures are what the server answers, by the contract", () => {
  expect(() =>
    ListTaskListEntriesResponse.parse({
      entries: LIST,
      counts: { needsYou: 8, beingHandled: 2, done: 2, now: 5 },
      nextCursor: null,
    }),
  ).not.toThrow();
  expect(() => GetMorningBriefResponse.parse(BRIEF)).not.toThrow();
});

test("the brief, a look's card and the Tasks list put the same work in the same group, for every kind in every state", () => {
  const tasks = groupTasksList(LIST);
  const groupOnList = new Map<string, TaskListGroup>();
  for (const [group, entries] of [
    ["needs_you", tasks.needsYou],
    ["being_handled", tasks.beingHandled],
    ["done", tasks.done],
  ] as const)
    for (const entry of entries) groupOnList.set(entry.id, group);

  const brief = groupBrief(BRIEF);
  const groupInBrief = new Map<string, TaskListGroup>();
  for (const [group, entries] of [
    ["needs_you", brief.needsYou],
    ["being_handled", brief.beingHandled],
    ["done", brief.done],
  ] as const)
    for (const entry of entries) groupInBrief.set(entry.entryId, group);

  for (const entry of [...BRIEF.needsYou, ...BRIEF.beingHandled]) {
    // A look's card reads the list itself: it finds what stands for the work by the same rule.
    expect({
      entry: entry.entryId,
      now: standingFor(entry.entryId, LIST)?.id,
    }).toEqual({ entry: entry.entryId, now: entry.current?.id });
    // The brief's group is the group the list shows that work in; work nothing stands for is Done.
    expect({
      entry: entry.entryId,
      group: groupInBrief.get(entry.entryId),
    }).toEqual({
      entry: entry.entryId,
      group: entry.current ? groupOnList.get(entry.current.id) : groupOf(null),
    });
  }

  // Alex's case: a task whose Bot waits on the person's answer is Needs you, never Done.
  expect(groupInBrief.get("task:t1")).toBe("needs_you");
  expect(groupInBrief.get("task:t2")).toBe("needs_you");
  // Every kind that waits on the person, cards included, counts the same in both.
  expect(brief.needsYou.map((entry) => entry.current?.id)).toEqual(
    tasks.needsYou.map((entry) => entry.id),
  );
  expect(brief.now).toBe(tasks.now);
  expect(new Set(tasks.needsYou.map((entry) => entry.kind))).toEqual(
    new Set(["item", "approval", "question", "card", "task", "handoff"]),
  );
});

test("a task the list shows as itself is found as itself; one it shows nothing for is nothing", () => {
  expect(standingFor("task:t3", LIST)?.id).toBe("task:t3");
  expect(standingFor("task:t6", LIST)).toBeNull();
  expect(standingFor("item:gone", LIST)).toBeNull();
  // A run that asked more than once: what waits on the person stands for the task, first by rank.
  const twice = [
    listed({
      id: "approval:old",
      kind: "approval",
      state: "done",
      taskId: "t9",
    }),
    listed({ id: "question:q9", kind: "question", taskId: "t9" }),
    listed({
      id: "approval:a9",
      kind: "approval",
      ask: "approval",
      taskId: "t9",
    }),
  ];
  expect(standingFor("task:t9", twice)?.id).toBe("question:q9");
});
