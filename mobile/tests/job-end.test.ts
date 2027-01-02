/**
 * A SUBTHREAD WHOSE JOB ENDED, ON THE PHONE, READ AS THE WEB APP READS IT (src/main-chat/job-end-rows.ts, over the copy
 * of shared/job-end.ts): its Bot no longer drives, the line it ended on sits where it was said, the strip with how it
 * ended stands until the person writes there again, and a step the person's Stop cut off says stopped.
 *
 * FOUND ON 1.5: the phone never read the job, so a job the person stopped kept "{Bot} is driving" with Take over, its
 * subthread ended on its last step with nothing saying how it ended, and the step its Stop cut off read as done.
 * REPORTED ON 1.5 (web, the same rule): a job the person stopped kept "{Bot} · Stopped" under the new exchange after
 * they wrote in its subthread again, and the line it ended on went from the history.
 *
 * Each subthread is built from staging's shape: the job as the task list answers it, the messages as the conversation
 * answers them, newest first.
 */
import { expect, test } from "bun:test";
import type { ConversationMessage, Task } from "../src/api/generated/model";
import { placeEndings, readSubthreadJob } from "../src/main-chat/job-end-rows";
import { stoppedLabel } from "../src/routines";
import { NO_CALLS, stepLines } from "../src/run-steps";
import { jobHeld, stoppedByYouNow } from "../src/shared-copy/job-end";
import {
  JOB_COULD_NOT_FINISH_WORD,
  JOB_DONE_WORD,
  JOB_STOPPED_WORD,
} from "../src/shared-copy/job-end-words";

const SUBTHREAD = "list-home-folder";
const LEAD = "general-assistant";
const STOPPED_AT = "2027-01-01T23:14:41.681Z";
const SAID_AT = "2027-01-01T23:14:45.301Z";
const STOP_LINE = "Stopped, as you asked. It hadn't finished a step yet.";
const CUT_OFF =
  "Outcome unknown: this call was started, and the run was cut off before its result was recorded. Nobody knows whether it happened.";

const task = (over: Partial<Task>): Task => ({
  id: "task-home-folder",
  botId: LEAD,
  conversationId: SUBTHREAD,
  threadId: "launch-thread",
  title: "List the home folder",
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originConversationId: "main-general",
  status: "working",
  jobState: "at_work",
  stopReason: null,
  failure: null,
  failedAt: null,
  stoppedAt: null,
  next: null,
  resolvedAt: null,
  createdAt: "2027-01-01T23:00:00.000Z",
  updatedAt: STOPPED_AT,
  ...over,
});

const STOPPED: Partial<Task> = {
  status: "failed",
  jobState: "stopped",
  failure: "you stopped it",
  failedAt: STOPPED_AT,
  stoppedAt: STOPPED_AT,
  ending: { text: STOP_LINE, at: SAID_AT },
  endings: [{ text: STOP_LINE, at: SAID_AT }],
};

const message = (
  id: string,
  role: ConversationMessage["role"],
  text: string,
  createdAt: string,
): ConversationMessage => ({
  id,
  role,
  personId: role === "person" ? "p1" : null,
  botId: role === "person" ? null : LEAD,
  text,
  status: "completed",
  createdAt,
});

/** The brief and the step the Stop cut off, newest first. */
const HOME_FOLDER = [
  message("r-ls", "tool", CUT_OFF, STOPPED_AT),
  message(
    "brief",
    "person",
    "List the home folder",
    "2027-01-01T23:00:00.000Z",
  ),
];
/** Then the person writes again and the Bot answers. */
const WROTE_AGAIN = [
  message(
    "desktop",
    "bot",
    "Your desktop has 3 items.",
    "2027-01-01T23:16:09.000Z",
  ),
  message(
    "again",
    "person",
    "Try the desktop folder instead",
    "2027-01-01T23:16:02.114Z",
  ),
  ...HOME_FOLDER,
];

/** The rows as the list draws them, newest first: each message's id, and each ending line. */
const rowsOf = (
  messages: readonly ConversationMessage[],
  job: ReturnType<typeof readSubthreadJob>,
) =>
  placeEndings(
    messages.map((one) => one.id),
    job.endings,
    (row, id) => row === id,
    (ending) => `ending: ${ending.text}`,
  );

test("stopped: its Bot no longer drives, the strip says Stopped, and the stop line is the last thing said", () => {
  const job = readSubthreadJob([task(STOPPED)], SUBTHREAD, HOME_FOLDER, LEAD);
  expect({
    driving: job.driving,
    stoppedByYou: job.stoppedByYou,
    end: job.end,
    label: job.label,
  }).toEqual({
    driving: false,
    stoppedByYou: true,
    end: "stopped",
    label: JOB_STOPPED_WORD,
  });
  expect(rowsOf(HOME_FOLDER, job)).toEqual([
    `ending: ${STOP_LINE}`,
    "r-ls",
    "brief",
  ]);
});

test("the person wrote again after the stop: the strip goes, and the stop line stays above their message", () => {
  // A server keeping its endings: the stop line is no longer the conversation's last (`ending` is gone).
  const job = readSubthreadJob(
    [task({ ...STOPPED, ending: null })],
    SUBTHREAD,
    WROTE_AGAIN,
    LEAD,
  );
  expect({ end: job.end, label: job.label, driving: job.driving }).toEqual({
    end: null,
    label: null,
    driving: false,
  });
  expect(rowsOf(WROTE_AGAIN, job)).toEqual([
    "desktop",
    "again",
    `ending: ${STOP_LINE}`,
    "r-ls",
    "brief",
  ]);
});

/*
 * SEEN ON 1.5 (staging): the person stopped a job, wrote in its subthread and the Bot answered; after a reload the
 * subthread closed on "{Bot} · Done". The server reads a stopped job the person carried on, and the Bot answered, as
 * done (the same as after a failure): the job as the task list then answers it. That is the person's own exchange
 * ending, not the job, so no strip says an end, and nothing reads Done.
 */
test("the person wrote again after the stop and the Bot answered: still no strip, and nothing reads Done", () => {
  const job = readSubthreadJob(
    [
      task({
        status: "ready_for_review",
        jobState: "succeeded",
        failure: null,
        failedAt: null,
        stoppedAt: null,
        ending: null,
        endings: [{ text: STOP_LINE, at: SAID_AT }],
        updatedAt: "2027-01-01T23:16:09.000Z",
      }),
    ],
    SUBTHREAD,
    WROTE_AGAIN,
    LEAD,
  );
  expect({ end: job.end, label: job.label, driving: job.driving }).toEqual({
    end: null,
    label: null,
    driving: false,
  });
  expect(rowsOf(WROTE_AGAIN, job)).toEqual([
    "desktop",
    "again",
    `ending: ${STOP_LINE}`,
    "r-ls",
    "brief",
  ]);
});

test("carried on after the stop (Try again): its Bot drives again, nothing says an end, and the stop line stays where it was said", () => {
  const carried = [
    message("working", "tool", "Listed 12 items.", "2027-01-01T23:20:00.000Z"),
    ...HOME_FOLDER,
  ];
  const job = readSubthreadJob(
    [
      task({
        status: "working",
        jobState: "at_work",
        endings: [{ text: STOP_LINE, at: SAID_AT }],
        updatedAt: "2027-01-01T23:20:00.000Z",
      }),
    ],
    SUBTHREAD,
    carried,
    LEAD,
  );
  expect({ driving: job.driving, end: job.end }).toEqual({
    driving: true,
    end: null,
  });
  expect(rowsOf(carried, job)).toEqual([
    "working",
    `ending: ${STOP_LINE}`,
    "r-ls",
    "brief",
  ]);
});

/*
 * A job the person took over is held, never ended (shared/job-end.ts `jobHeld`): no strip says it
 * stopped, and a line it ended on before it carried on stays where it was said.
 */
test("taken over: held is under way, so no strip says it ended, and an earlier stop line stays where it was said", () => {
  const held = task({
    status: "working",
    jobState: "held",
    endings: [{ text: STOP_LINE, at: SAID_AT }],
    updatedAt: "2027-01-01T23:20:00.000Z",
  });
  const job = readSubthreadJob([held], SUBTHREAD, HOME_FOLDER, LEAD);
  expect({ end: job.end, label: job.label, held: jobHeld(held) }).toEqual({
    end: null,
    label: null,
    held: true,
  });
  expect(rowsOf(HOME_FOLDER, job)).toContain(`ending: ${STOP_LINE}`);
});

test("every way a job ends says its word, from the shared words; a server that keeps only the last line still shows it", () => {
  const failed = readSubthreadJob(
    [
      task({
        status: "failed",
        jobState: "failed",
        failedAt: STOPPED_AT,
        failure: "the request ended",
        // An older server: only the line while it is the conversation's last.
        ending: {
          text: "I couldn't finish this: the request ended.",
          at: SAID_AT,
        },
      }),
    ],
    SUBTHREAD,
    HOME_FOLDER,
    LEAD,
  );
  expect({ end: failed.end, label: failed.label }).toEqual({
    end: "failed",
    label: JOB_COULD_NOT_FINISH_WORD,
  });
  expect(failed.endings.map((one) => one.before)).toEqual([null]);
  const done = readSubthreadJob(
    [task({ status: "ready_for_review", jobState: "succeeded" })],
    SUBTHREAD,
    [
      message("done", "bot", "Your home folder has 12 items.", SAID_AT),
      HOME_FOLDER[1] as ConversationMessage,
    ],
    LEAD,
  );
  expect({ end: done.end, label: done.label, endings: done.endings }).toEqual({
    end: "done",
    label: JOB_DONE_WORD,
    endings: [],
  });
  const short = readSubthreadJob(
    [
      task({
        status: "stopped",
        jobState: "stopped",
        stopReason: "step_limit",
      }),
    ],
    SUBTHREAD,
    HOME_FOLDER,
    LEAD,
  );
  expect(short.label).toBe(stoppedLabel("step_limit"));
  // No job read yet: the subthread's own driver decides, as before.
  expect(readSubthreadJob([], SUBTHREAD, HOME_FOLDER, LEAD).driving).toBe(true);
});

test("a step its run was cut off under reads cut off: stopped where the person's Stop did it, else interrupted", () => {
  const known = new Map([
    ["ls", { name: "computer_run_command", args: '{"command":"ls ~"}' }],
  ]);
  const cutOff = message("ls", "tool", CUT_OFF, STOPPED_AT);
  const [interrupted] = stepLines([cutOff], known);
  const [stopped] = stepLines([cutOff], known, "stopped");
  expect({
    interrupted: interrupted?.outcome,
    stopped: stopped?.outcome,
    saysStopped: stopped?.label.endsWith(", stopped"),
    saysInterrupted: interrupted?.label.endsWith(", interrupted"),
  }).toEqual({
    interrupted: "interrupted",
    stopped: "interrupted",
    saysStopped: true,
    saysInterrupted: true,
  });
  // A step that answered is untouched by the word.
  expect(
    stepLines([message("s", "tool", "Done.", SAID_AT)], NO_CALLS, "stopped")[0]
      ?.outcome,
  ).toBeUndefined();
});

/*
 * A RUN A TAKE OVER ENDED IS NEVER SAID AS STOPPED, WITH THE JOB HELD OR HANDED BACK (`runStopSaid`). SEEN ON STAGING
 * (1.5): a held job's subthread said "The Bot was stopped before it finished" under its Held card. A take over ends the
 * run through the same stop as the person's Stop, so the thread's last run is kept `cancelled` either way.
 */
test("a subthread taken over says no stop for the run the take over ended, held or handed back; a job stopped since does", () => {
  const held = task({ jobState: "held" });
  const handedBack = task({ jobState: "accepted" });
  // Held: whatever the server counts of take overs.
  expect(readSubthreadJob([held], SUBTHREAD, HOME_FOLDER, LEAD, true).runStopSaid).toBe(false);
  // Handed back: run 2, and nothing stopped it since.
  expect(readSubthreadJob([handedBack], SUBTHREAD, HOME_FOLDER, LEAD, true).runStopSaid).toBe(false);
  // Stopped by the person after it was handed back: their stop is said.
  expect(readSubthreadJob([task(STOPPED)], SUBTHREAD, HOME_FOLDER, LEAD, true).runStopSaid).toBe(true);
  // Never taken over: a stopped run is said, as before.
  expect(readSubthreadJob([handedBack], SUBTHREAD, HOME_FOLDER, LEAD, false).runStopSaid).toBe(true);
  // The job not read yet, in a subthread taken over: nothing said until it is, so a held job never flashes it.
  expect(readSubthreadJob(undefined, SUBTHREAD, HOME_FOLDER, LEAD, true).runStopSaid).toBe(false);
  expect(readSubthreadJob(undefined, SUBTHREAD, HOME_FOLDER, LEAD, false).runStopSaid).toBe(true);
});

/*
 * A JOB STOPPED HERE READS STOPPED THE MOMENT STOP IS PRESSED (`stoppedByYouNow`), as the server reads it from when the
 * Stop lands. SEEN ON STAGING (1.5, both Bot kinds): a subthread opened 0.1 s after the Stop said "{Bot} is driving"
 * with the message box taken away until the Stop's answer came back.
 */
test("a job stopped here reads stopped at once: its Bot no longer drives, and the person stopped it", () => {
  const atWork = task({ status: "working", jobState: "at_work" });
  expect(readSubthreadJob([atWork], SUBTHREAD, HOME_FOLDER, LEAD).driving).toBe(true);
  const pressed = stoppedByYouNow(atWork, STOPPED_AT);
  const job = readSubthreadJob([pressed], SUBTHREAD, HOME_FOLDER, LEAD);
  expect({ driving: job.driving, stoppedByYou: job.stoppedByYou }).toEqual({
    driving: false,
    stoppedByYou: true,
  });
  // As the server answers a person's Stop, for the apps already out: failed with stoppedAt.
  expect(pressed).toMatchObject({
    status: "failed",
    jobState: "stopped",
    stoppedAt: STOPPED_AT,
    stoppedBy: "person",
  });
  // A job already ended is left as it is.
  const done = task({ status: "ready_for_review", jobState: "succeeded" });
  expect(stoppedByYouNow(done, STOPPED_AT)).toBe(done);
});
