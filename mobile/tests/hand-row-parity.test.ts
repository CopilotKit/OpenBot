/**
 * Where a handed-out job stands on the phone's row under a Bot's reply is where the web app's row says it stands
 * (../src/main-chat/hand-row.ts against app/src/components/tasks/task-thread.tsx `cardState`, which the web's
 * hand-row.tsx draws): on every way the server says a job stands, a server that says the job's state and an older one
 * that says only its status, and in the web app's words for it.
 */
import { expect, test } from "bun:test";
import { listWords } from "../../shared/inbox-words";
import { JOB_HELD_LABEL } from "../../shared/job-end-words";
import { cardState } from "../../app/src/components/tasks/task-thread";
import {
  TASK_DONE_LABEL,
  TASK_FAILED_LABEL,
  TASK_STOPPED_LABEL,
} from "../../app/src/lib/tasks/queries";
import type { Task } from "../src/api/generated/model";
import { handRowOf, handRowState } from "../src/main-chat/hand-row";

type Said = Pick<Task, "status" | "jobState" | "stoppedAt">;

const STOPPED_AT = "2026-12-31T10:02:00Z";

/** How the server says a job stands, as listTasks and getTask send it. */
const SAME: [string, Said][] = [
  ["handed out", { status: "working", jobState: "accepted" }],
  ["at work", { status: "working", jobState: "at_work" }],
  [
    "waiting on the person",
    { status: "needs_input", jobState: "waiting_for_you" },
  ],
  ["done", { status: "ready_for_review", jobState: "succeeded" }],
  ["couldn't finish", { status: "failed", jobState: "failed" }],
  [
    "stopped by the person",
    { status: "failed", jobState: "stopped", stoppedAt: STOPPED_AT },
  ],
  // An older server: the status alone.
  ["working, an older server", { status: "working" }],
  ["waiting on the person, an older server", { status: "needs_input" }],
  ["ready for review, an older server", { status: "ready_for_review" }],
  ["resolved, an older server", { status: "resolved" }],
  ["couldn't finish, an older server", { status: "failed", stoppedAt: null }],
  [
    "stopped by the person, an older server",
    { status: "failed", stoppedAt: STOPPED_AT },
  ],
  // A state a newer server added: read by the status, as an older server's.
  [
    "a state neither app knows",
    { status: "working", jobState: "reviewing" as Task["jobState"] },
  ],
];

/**
 * OpenBot stopped the job's turn short (a run nobody watched at its step limit, a Bot that kept repeating): the web
 * reads it `stopped_short`, paused and carried on by a reply, drawn live in the tone of what needs the person. The
 * phone reads it Stopped, a quiet citation of work that ended.
 */
const CUT_SHORT: [string, Said][] = [
  ["stopped short by OpenBot", { status: "stopped", jobState: "stopped" }],
  ["stopped short by OpenBot, an older server", { status: "stopped" }],
];

/**
 * The person took the job over: the web reads it held, "You took over" (shared/job-end.ts `jobStanding`, which the
 * phone has as a generated copy). The phone's row reads it Working, the words the web's card said before 1.5 fixed it.
 */
const HELD: [string, Said][] = [
  ["taken over by the person", { status: "working", jobState: "held" }],
];

const WEB_WORDS: Record<string, string> = {
  working: "Working",
  needs: listWords(true).input,
  held: JOB_HELD_LABEL,
  done: TASK_DONE_LABEL,
  failed: TASK_FAILED_LABEL,
  stopped: TASK_STOPPED_LABEL,
};

const task = (said: Said): Task =>
  ({
    id: "task_pipeline",
    botId: "bot_research",
    conversationId: "c_pipeline",
    title: "Pipeline impact",
    ...said,
  }) as Task;

const botOf = (id: string) =>
  id === "bot_research"
    ? { id, name: "Growth Analyst", seed: "ga", finish: null }
    : undefined;

test("a job's row stands where the web app's does", () => {
  for (const [, said] of SAME)
    expect(handRowState(said as Task)).toBe(cardState(said));
  expect(handRowState(undefined)).toBe(cardState(undefined));
});

for (const [name, said] of [...CUT_SHORT, ...HELD]) {
  // Known difference: the web is the reference; see the phonecopies report.
  test.failing(`a job ${name} stands where the web app's does`, () => {
    expect(handRowState(said as Task)).toBe(cardState(said));
  });
}

test("the row says where it stands in the web app's words", () => {
  for (const [, said] of SAME) {
    const row = handRowOf(task(said), botOf);
    expect(row.said).toBe(`Growth Analyst · ${WEB_WORDS[cardState(said)]}`);
  }
});

for (const [name, said] of HELD) {
  // Known difference: the web is the reference; see the phonecopies report.
  test.failing(`a job ${name} says where it stands in the web app's words`, () => {
    const row = handRowOf(task(said), botOf);
    expect(row.said).toBe(`Growth Analyst · ${WEB_WORDS[cardState(said)]}`);
  });
}
