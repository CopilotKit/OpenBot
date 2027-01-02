import { expect, test } from "bun:test";
import type { TaskListEntry } from "@/lib/api/generated/model";
import {
  stoppedJobsByConversation,
  waitsByConversation,
} from "@/lib/sidebar-layout/review-waits";
import type { BotTask } from "@/lib/tasks/queries";

/*
 * FOR REVIEW NEVER HOLDS A JOB THE PERSON STOPPED. FOUND ON STAGING (1.5, build 347): "List the home
 * folder", stopped while it waited on the person at its computer step, still sat under For review with
 * the error mark after its subthread had ended. A stopped job is over at the person's word, with
 * nothing to review or try again (the server's `stoppedByThePerson`), so what it asked before the stop
 * is never For review, whatever a list read before the stop still says. Something asked in that
 * conversation after the stop is new, and counts; so is a newer job there.
 *
 * The rule the sidebar reads (`waitsByConversation` with `stoppedJobsByConversation`), against the
 * staging job's own shapes: the Tasks list's entry for it and the task list's record of it.
 */
const SUBTHREAD = "channel_93d681ce-6e1b-4e8c-81bd-c088ef541d7d";
const STOPPED_AT = "2027-01-01T23:14:41.681Z";

/** The Tasks list's entry for the job, as a read from before the stop landed answers it. */
const entry = (over: Partial<TaskListEntry> = {}): TaskListEntry => ({
  id: "task:b2a76215-a016-44e1-84df-e5abc2881ebb",
  kind: "task",
  sourceId: "b2a76215-a016-44e1-84df-e5abc2881ebb",
  state: "needs_you",
  speed: "today",
  rank: 1,
  title: "List the home folder",
  detail: null,
  ask: "retry",
  bots: [],
  taskId: "b2a76215-a016-44e1-84df-e5abc2881ebb",
  conversationId: SUBTHREAD,
  link: null,
  sourceApp: null,
  waitingOn: null,
  looksDone: null,
  returnedAt: null,
  raisedAt: "2027-01-01T23:01:14.000Z",
  updatedAt: "2027-01-01T23:01:14.000Z",
  doneAt: null,
  ...over,
});

/** The job, as the task list answers it once the person stopped it. */
const job = (over: Partial<BotTask> = {}): BotTask => ({
  id: "b2a76215-a016-44e1-84df-e5abc2881ebb",
  agentId: "agent_bd6e7d74-4dde-4415-afc1-f571002e6e5a",
  channelId: SUBTHREAD,
  threadId: "thread-home-folder",
  title: "List the home folder",
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originChannelId: "channel_77b858d6-461f-4aea-b21a-404ef99a3431",
  status: "failed",
  failure: "you stopped it",
  failedAt: STOPPED_AT,
  stoppedAt: STOPPED_AT,
  jobState: "stopped",
  next: null,
  resolvedAt: null,
  createdAt: "2027-01-01T23:00:00.000Z",
  updatedAt: "2027-01-01T23:14:45.301Z",
  ...over,
});

const review = (
  entries: TaskListEntry[],
  jobs: BotTask[],
): Record<string, string> =>
  Object.fromEntries(
    [
      ...waitsByConversation(
        entries,
        new Set(),
        stoppedJobsByConversation(jobs),
      ),
    ].map(([id, wait]) => [id, wait.attention]),
  );

test("the staging job the person stopped is not For review, from a list read before the stop", () => {
  // Without the job's record, the entry alone put it in For review, with the error mark.
  expect(review([entry()], [])).toEqual({ [SUBTHREAD]: "error" });
  expect(review([entry()], [job()])).toEqual({});
  // From an older server that says no job state: the same.
  expect(review([entry()], [job({ jobState: undefined })])).toEqual({});
});

test("what is asked in that conversation after the stop is For review; so is a newer job's ask there", () => {
  const after = entry({
    id: "approval:later",
    kind: "approval",
    ask: "approval",
    raisedAt: "2027-01-01T23:20:00.000Z",
  });
  expect(review([entry(), after], [job()])).toEqual({
    [SUBTHREAD]: "approval",
  });
  // A newer job in the same conversation, waiting on the person: the conversation isn't stopped.
  const newer = job({
    id: "task-newer",
    status: "needs_input",
    jobState: "waiting_for_you",
    failure: null,
    failedAt: null,
    stoppedAt: null,
    updatedAt: "2027-01-01T23:30:00.000Z",
  });
  expect(
    review([entry({ taskId: "task-newer", ask: "input" })], [job(), newer]),
  ).toEqual({ [SUBTHREAD]: "input" });
});

test("a job that couldn't finish, or OpenBot stopped, stays For review: only the person's stop ends it", () => {
  expect(
    review(
      [entry()],
      [job({ jobState: "failed", stoppedAt: null, failure: "Gmail refused" })],
    ),
  ).toEqual({ [SUBTHREAD]: "error" });
  expect(
    review(
      [entry({ ask: "input" })],
      [job({ status: "stopped", jobState: "stopped", stoppedAt: null })],
    ),
  ).toEqual({ [SUBTHREAD]: "input" });
});
