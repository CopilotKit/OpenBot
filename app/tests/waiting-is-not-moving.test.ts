import { afterEach, expect, test } from "bun:test";
import type { Query } from "@tanstack/react-query";
import { type GroupConversation, streamingReply } from "@/lib/groups";
import { HINT_FALLBACK_MS, noteKindsSent } from "@/lib/live/hinted";
import {
  type BotTask,
  taskListQueryOptions,
  taskQueryOptions,
} from "@/lib/tasks/queries";

/**
 * WAITING IS NOT MOVING. A task that needs the person's input waits for them, which can be days, and
 * the task list was read to its end every three seconds for as long as one did. A group conversation
 * read its transcript every second and a half for as long as a reply said it was running, with no
 * end, so a reply the server gave up on was read for good. Against a list of three hundred tasks.
 */

afterEach(() => noteKindsSent([]));

const task = (at: number, status: string): BotTask =>
  ({ id: `task-${at}`, status }) as BotTask;

/** The interval a read's options give for the data it holds. */
function intervalFor<T>(
  options: { refetchInterval?: unknown },
  data: T,
): number | false | undefined {
  const interval = options.refetchInterval as
    | ((query: Query<T>) => number | false | undefined)
    | undefined;
  return interval?.({ state: { data } } as Query<T>);
}

const waiting = Array.from({ length: 300 }, (_, at) =>
  task(at, at % 3 === 0 ? "needs_input" : "resolved"),
);

test("three hundred tasks, a hundred of them waiting on the person, are not read again every three seconds", () => {
  noteKindsSent(["needsYou"]);
  expect(intervalFor(taskListQueryOptions(), waiting)).toBe(false);
  // A task card waiting on the person is read on the server's word too.
  expect(intervalFor(taskQueryOptions("task-0"), waiting[0])).toBe(false);
  // From a server that sends no hint, slowly.
  noteKindsSent([]);
  expect(intervalFor(taskListQueryOptions(), waiting)).toBe(HINT_FALLBACK_MS);
});

test("a task that works is still followed closely where no hint says what it did", () => {
  const working = [...waiting, task(300, "working")];
  noteKindsSent([]);
  expect(intervalFor(taskListQueryOptions(), working)).toBe(3_000);
  expect(intervalFor(taskQueryOptions("task-300"), working.at(-1))).toBe(3_000);
  // Every change of a task's state is announced, so the list is read on that word alone.
  noteKindsSent(["needsYou"]);
  expect(intervalFor(taskListQueryOptions(), working)).toBe(false);
});

const group = (
  status: string,
  minutesAgo: number,
  now: number,
): GroupConversation =>
  ({
    bots: [],
    people: [],
    messages: [
      {
        status,
        agentId: "bot",
        createdAt: new Date(now - minutesAgo * 60_000).toISOString(),
      },
    ],
  }) as unknown as GroupConversation;

test("a group reply is read as it streams, up to a deadline, and a queued one waits for the conversation's events", () => {
  const now = Date.now();
  expect(streamingReply(group("running", 1, now), now)).toBe(true);
  // A reply still running after ten minutes is one the server gave up on.
  expect(streamingReply(group("running", 11, now), now)).toBe(false);
  // Queued: a Bot starting is an event on the conversation, which reads it again.
  expect(streamingReply(group("queued", 0, now), now)).toBe(false);
  expect(streamingReply(group("completed", 0, now), now)).toBe(false);
});
