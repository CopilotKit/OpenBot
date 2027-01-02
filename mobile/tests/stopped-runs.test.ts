/**
 * A run OpenBot stopped before its Bot finished: at the step limit of a run nobody watches, or
 * because the Bot kept repeating itself. The server answers a routine's run and a task as
 * `stopped` with a `stopReason`, and a check's last run as `failed` with a `stopReason` (its outcome
 * is a closed list).
 *
 * FOUND IN THE PRODUCT: a routine run stopped at the 100-step limit read "Succeeded" on the web, and
 * the phone said nothing at all about it, and a stopped check read as a failure. The phone says it
 * stopped and why, in the tone of what needs the person, as the web app does.
 */
import { expect, test } from "bun:test";
import type { LastCheckIn, Task } from "../src/api/generated/model";
import { taskGroup, taskLabel } from "../src/bot-activity";
import { lastRunLine as checkLine, checkStopped } from "../src/proactivity";
import {
  lastRunLine,
  routineLines,
  routineWaiting,
  runLabel,
  runTone,
  waitingLine,
} from "../src/routines";
import { taskLine, waitingTasks } from "../src/tasks";

test("a stopped routine run says it stopped and why, never Succeeded, in the tone of what needs the person", () => {
  const stepLimit = runLabel("stopped", "step_limit");
  const repeating = runLabel("stopped", "repeating");
  const noProgress = runLabel("stopped", "no_progress");
  const newer = runLabel("stopped", "out_of_time");
  for (const label of [stepLimit, repeating, noProgress, newer]) {
    expect(label).not.toBeNull();
    expect(label).toMatch(/^Stopped/);
    expect(label).not.toBe("Succeeded");
  }
  /*
   * Each reason in its own words, and one the phone doesn't know is still a stop. FOUND IN THE
   * PRODUCT: a run stopped for turning up nothing new read "kept repeating" over the server's
   * sentence saying the steps kept turning up nothing new.
   */
  expect(new Set([stepLimit, repeating, noProgress, newer]).size).toBe(4);
  expect(runTone("stopped")).toBe("warning");
  expect(lastRunLine("stopped", "step_limit")).toBe(`Last run: ${stepLimit}`);
  // The routine's row says so, and it is not the row's failure alert.
  const lines = routineLines({
    enabled: true,
    nextRunAt: null,
    lastRun: { status: "stopped", stopReason: "step_limit" },
  });
  expect(lines.description).toContain(`Last run: ${stepLimit}`);
  expect(lines.alert).toBeUndefined();
});

/*
 * A routine whose run waits on the person skips its times until they answer, so its newest run is a
 * skipped one. Before 1 Jan 2027 the phone's row said only when it ran next, and nothing about the
 * question. It says it waits, with the times skipped, and where the question is, whatever ran since.
 */
test("a routine whose run waits on the person says so on its row, with the times skipped, and where to answer", () => {
  const waits = {
    enabled: true,
    nextRunAt: null,
    lastRun: { status: "skipped" },
    conversation: { id: "conv_routine", gone: false },
    waiting: {
      runId: "run_asking",
      conversationId: "conv_asking",
      since: "2027-01-01T09:00:00Z",
      skippedRuns: 2,
    },
  };
  expect(routineWaiting(waits)).toEqual({
    conversationId: "conv_asking",
    skippedRuns: 2,
  });
  expect(routineLines(waits).description).toContain(
    waitingLine({ skippedRuns: 2 }),
  );
  expect(waitingLine({ skippedRuns: 2 })).toContain("2 runs skipped");
  expect(routineLines(waits).alert).toBeUndefined();
  // A server from before it: a last run that waits still says so, and asks in its conversation.
  const older = {
    enabled: true,
    nextRunAt: null,
    lastRun: { status: "waiting" },
    conversation: { id: "conv_routine", gone: false },
  };
  expect(routineWaiting(older)).toEqual({
    conversationId: "conv_routine",
    skippedRuns: 0,
  });
  // Nothing waits: no such line.
  expect(
    routineWaiting({ ...older, lastRun: { status: "succeeded" } }),
  ).toBeNull();
});

const look = (overrides: Partial<LastCheckIn>): LastCheckIn => ({
  outcome: "failed",
  trigger: "schedule",
  skipReason: null,
  why: null,
  itemsRaised: 0,
  startedAt: "2026-12-09T09:00:00Z",
  finishedAt: "2026-12-09T09:05:00Z",
  ...overrides,
});

test("a check OpenBot stopped says it stopped and why, never Checked as a failure", () => {
  const why = "OpenBot stopped this check at the step limit.";
  const now = new Date("2026-12-09T09:10:00Z");
  const stopped = look({ stopReason: "step_limit", why });
  expect(checkStopped(stopped)).toBe(true);
  const line = checkLine(stopped, now);
  expect(line).toMatch(/^Stopped /);
  expect(line).toContain(why);
  // A failure with no stopReason is still a failure.
  const failed = look({ stopReason: null, why: "Gmail didn't answer." });
  expect(checkStopped(failed)).toBe(false);
  expect(checkLine(failed, now)).toMatch(/^Checked /);
});

const task = (overrides: Partial<Task>): Task =>
  ({
    id: "t1",
    status: "stopped",
    stopReason: "step_limit",
    stoppedAt: null,
    updatedAt: "2026-12-09T09:00:00Z",
    ...overrides,
  }) as unknown as Task;

test("a task OpenBot stopped waits on the person and reads stopped, never Done", () => {
  const stopped = task({});
  expect(waitingTasks([stopped]).map((each) => each.status)).toEqual([
    "stopped",
  ]);
  expect(taskLine("Ada", "stopped", "step_limit")).toBe(
    `Ada · ${runLabel("stopped", "step_limit")}`,
  );
  expect(taskGroup(stopped)).toBe("stopped");
  expect(taskLabel(stopped, taskGroup(stopped))).toBe(
    runLabel("stopped", "step_limit"),
  );
});
