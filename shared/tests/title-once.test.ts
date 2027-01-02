import { expect, test } from "bun:test";
import { withoutTitle } from "../title-once";
import { approvalTitle, stopJobsCount } from "../tool-name";

/**
 * THE LINE UNDER AN APPROVAL'S TITLE NEVER SAYS THE TITLE AGAIN, held against the server's own
 * summaries for two kinds of approval and the title every surface heads them with (`approvalTitle`).
 * The stop-all card read "Stop 2 jobs in this conversation" over "Stop 2 jobs in this conversation.
 * Work they already finished stays done".
 */

const stopAll = {
  toolRef: "openbot-settings/stop_jobs",
  scope: "openbot-settings",
  args: { tasks: ["task-a", "task-b"] },
  target: { change: { count: 2 } },
};

const checksSetUp = {
  toolRef: "openbot-settings/manage_chief_of_staff",
  scope: "openbot-settings",
  args: { action: "set_up" },
};

test("a summary that opens with its approval's title keeps only what it adds", () => {
  expect(approvalTitle(stopAll)).toBe("Stop 2 jobs in this conversation");
  expect(
    withoutTitle(
      approvalTitle(stopAll),
      "Stop 2 jobs in this conversation. Work they already finished stays done",
    ),
  ).toBe("Work they already finished stays done");

  expect(approvalTitle(checksSetUp)).toBe("Set up your checks across Bots");
  expect(
    withoutTitle(
      approvalTitle(checksSetUp),
      "Set up your checks across Bots: a new Bot of yours that hears from 3 of your Bots and can ask each of them what they found. The first look runs now, and what needs you comes to your Inbox.",
    ),
  ).toBe(
    "A new Bot of yours that hears from 3 of your Bots and can ask each of them what they found. The first look runs now, and what needs you comes to your Inbox.",
  );
});

test("the stop-all title counts the jobs the server says it stops, not every id the Bot named", () => {
  // FOUND IN THE END-TO-END TEST (1 Jan 2027): 11 named, 4 still going; the title said 11.
  const named = Array.from({ length: 11 }, (_, at) => `task-${at}`);
  const action = {
    ...stopAll,
    args: { tasks: named },
    target: { change: { count: 4 } },
  };
  expect(approvalTitle(action)).toBe("Stop 4 jobs in this conversation");
  expect(
    withoutTitle(
      approvalTitle(action),
      "Stop 4 jobs in this conversation. Work they already finished stays done",
    ),
  ).toBe("Work they already finished stays done");
  expect(approvalTitle({ ...action, target: { change: { count: 1 } } })).toBe(
    "Stop a job in this conversation",
  );
  /*
   * A request made before the server gave the count is counted by the jobs its preview lists, never
   * by the ids the Bot named (FOUND IN TESTING: the chat's step line said "Stop 3 jobs" over a card
   * that said 2). With neither, no number.
   */
  expect(
    approvalTitle({
      ...action,
      target: {
        change: { before: { "task-1": "at_work", "task-2": "at_work" } },
      },
    }),
  ).toBe("Stop 2 jobs in this conversation");
  expect(approvalTitle({ ...action, target: { change: {} } })).toBe(
    "Stop jobs in this conversation",
  );
  expect(
    approvalTitle({
      toolRef: stopAll.toolRef,
      scope: stopAll.scope,
      args: { tasks: named },
    }),
  ).toBe("Stop jobs in this conversation");
});

test("every count of the jobs a stop-all stops reads the server's, from a target or a change", () => {
  const named = ["task-a", "task-b", "task-c"];
  // The server's count, whether handed the approval's target or the change itself.
  expect(stopJobsCount({ change: { count: 2, before: { a: 1 } } })).toBe(2);
  expect(stopJobsCount({ count: 2 })).toBe(2);
  expect(stopJobsCount({ count: 0 })).toBe(0);
  // Else the jobs its preview lists.
  expect(stopJobsCount({ before: { a: "at_work", b: "at_work" } })).toBe(2);
  // Never the ids the call named, and nothing when the server said nothing.
  expect(stopJobsCount({ tasks: named })).toBeUndefined();
  expect(stopJobsCount(undefined)).toBeUndefined();
  expect(stopJobsCount({ count: -1 })).toBeUndefined();
  expect(stopJobsCount({ count: 2.5 })).toBeUndefined();
});

test("a summary that is only its title says nothing more; one that goes on, or says something else, is kept", () => {
  const title = approvalTitle(stopAll);
  expect(withoutTitle(title, "Stop 2 jobs in this conversation.")).toBe("");
  // Matched without case, quotes or spacing.
  expect(
    withoutTitle(
      "Delete the goal “Ship 1.3”",
      'delete the goal "Ship 1.3". It can\'t be undone',
    ),
  ).toBe("It can't be undone");
  // The same sentence goes on: it says more than the title.
  const goesOn = "Stop 2 jobs in this conversation and the routine behind them";
  expect(withoutTitle(title, goesOn)).toBe(goesOn);
  // Something else altogether.
  const other = "Change your name from “Sam” to “Sam Rivera”.";
  expect(withoutTitle("Change your settings", other)).toBe(other);
  // A quote that opens what follows stays with it.
  expect(
    withoutTitle(title, "Stop 2 jobs in this conversation. “Review” stays"),
  ).toBe("“Review” stays");
});
