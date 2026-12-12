import { expect, test } from "bun:test";
import {
  ALREADY_WAITING,
  DECLINED_BY_PERSON,
  HANDLED_BY_PERSON,
  NOT_DONE,
  NOT_RUN_AFTER_FAILURE,
  NOT_RUN_UNANSWERED,
  NOT_RUN_WHILE_WAITING,
  notCarriedOut,
  notDoneOnRecheck,
  OUTCOME_UNKNOWN,
  WITHDRAWN_APPROVALS_OFF,
  WITHDRAWN_RULE_ALLOWS,
} from "./approval-outcomes";
import { ANSWERED_DIRECTLY } from "./subagent";
import {
  NOT_STARTED_REASONS,
  type SubtaskEndingKind,
  subtaskEnding,
} from "./subtask-ending";

/*
 * EVERY ANSWER A `run_subagent` CALL CAN BE GIVEN, AS ITS PRODUCER WRITES IT, READ AS HOW IT ENDED.
 *
 * FOUND ON OPENBOT CLOUD: the person pressed Send now while a Bot's eight subtasks were out, and the
 * runtime answered each open call `{"status":"stopped",...}`. The row did not know that answer, and
 * drew all eight "Didn't finish": one stopped while it worked and six that never began. No test had
 * walked the answers the real producers give. This one does, and no answer here may fall through to
 * `unrecognised`, the kind kept for an answer nobody is known to give.
 *
 * The server's and the runtime's strings are copied verbatim from their producer, named beside each. The server's own test imports `subtaskEnding` and checks the server's producers against it
 * directly, so a producer that changes its words goes red there.
 */
const THREAD = "55569917-dab5-85b7-81b6-84d597211f6e";

/** What the server puts in a tool result, as the store keeps it: its JSON, encoded once more. */
const stored = (value: unknown) => JSON.stringify(JSON.stringify(value));

/** A call that stopped its subagent by aborting, as `AbortController.abort()` words it. */
const ABORTED = "This operation was aborted";

/** `notAToolYouHold(name)`, the server. */
const notAToolYouHold = (name: string) =>
  `Refused: you hold no tool named ${name}, so nothing ran. If you hold more tools than you were shown, find the one you need with search_tools and call it by the name it returns; otherwise do this another way or say you could not.`;

const PRODUCERS: readonly {
  from: string;
  answer: string;
  kind: SubtaskEndingKind;
  reason?: string | RegExp;
}[] = [
  // the server: the subagent tool's own results, through `answer(...)`.
  {
    from: "subagent.ts, finished",
    answer: stored({ answer: "Healthy.", threadId: THREAD, steps: 2 }),
    kind: "finished",
  },
  {
    from: "subagent.ts, finished with no tool called",
    answer: stored({
      answer: "PONG",
      threadId: THREAD,
      worked: ANSWERED_DIRECTLY,
    }),
    kind: "finished",
  },
  {
    from: "subagent.ts, finished on a model and a Bot of its own",
    answer: stored({
      answer: "Redesigned.",
      threadId: THREAD,
      steps: 3,
      model: "Claude Opus 5.5",
      bot: "Designer",
    }),
    kind: "finished",
  },
  {
    from: "subagent.ts, handed back",
    answer: stored({
      handedBack: {
        tool: "mcp__accounts__post_note",
        args: { name: "Acme Robotics" },
        reason: "This action is waiting for your approval.",
      },
      next: "The subagent stopped before this action and nothing was done; the person has not been asked. If it still needs doing, call that tool yourself in this conversation with those arguments, so the person is asked here.",
      threadId: THREAD,
      steps: 2,
    }),
    kind: "handed-back",
  },
  {
    from: "subagent.ts, did not finish",
    answer: stored({
      error:
        "The subagent did not finish: Your model provider turned down the request. Try again, or ask an admin if it keeps happening.",
      threadId: THREAD,
      steps: 4,
    }),
    kind: "failed",
    reason:
      "Your model provider turned down the request. Try again, or ask an admin if it keeps happening.",
  },
  // A server before the codes: no code, and still not started, never blocked.
  {
    from: "subagent.ts before the codes, no task",
    answer:
      "Refused. No subagent was started: say what the task is and what answer you want back.",
    kind: "not-started",
  },
  {
    from: "subagent.ts before the codes, the most one answer may",
    answer: JSON.stringify(
      "Refused. No subagent was started: this answer has started 100 subagents, the most one answer may. Do the rest of the work yourself.",
    ),
    kind: "not-started",
  },
  {
    from: "subagent.ts before the codes, the one-round rule (EBNX14)",
    answer:
      "Refused. No subagent was started: this task has already had a round of subagents. Start another only for a part that needs their answers, and say in needs what it needs from them; otherwise finish the work yourself in this conversation.",
    kind: "not-started",
  },
  {
    from: "subagent.ts before the codes, the person's leave",
    answer:
      "Refused. No subagent was started: the work was not given to Designer",
    kind: "not-started",
  },
  // A server with the codes (agents/not-started.ts `notStarted`), as each engine stores it.
  ...NOT_STARTED_REASONS.filter((code) => code !== "blocked").map((code) => ({
    from: `subagent.ts, not started (${code})`,
    answer: `Refused. No subagent was started (${code}): the server's words for the Bot.`,
    kind: "not-started" as const,
    reason: /^the server's words for the Bot\.$/,
  })),
  {
    from: "subagent.ts, not started, through the headless middleware's encoding",
    answer: JSON.stringify(
      "Refused. No subagent was started (one-round): this task has already had a round of subagents.",
    ),
    kind: "not-started",
  },
  {
    from: "subagent.ts, not started, behind a built-in Bot's Error:",
    answer:
      "Error: Refused. No subagent was started (task-cap): this task has started 6 subagents, the most one task may.",
    kind: "not-started",
  },
  {
    from: "subagent.ts, a code added after this app",
    answer:
      "Refused. No subagent was started (a-later-reason): the server's words for the Bot.",
    kind: "not-started",
  },
  {
    from: "subagent.ts, blocked: the person's leave",
    answer:
      "Refused. No subagent was started (blocked): the work was not given to Designer",
    kind: "refused",
    reason: "No subagent was started: the work was not given to Designer",
  },
  // the server: the headless middleware's answers.
  {
    from: "headless-tools.ts, notAToolYouHold",
    answer: notAToolYouHold("run_subagent"),
    kind: "refused",
  },
  {
    from: "headless-tools.ts, a call that threw",
    answer: JSON.stringify({
      ok: false,
      error: "The audit trail could not be written.",
    }),
    kind: "failed",
    reason: "The audit trail could not be written.",
  },
  {
    from: "headless-tools.ts, a call that threw on its turn's stop",
    answer: JSON.stringify({ ok: false, error: ABORTED }),
    kind: "stopped",
  },
  {
    from: "headless-tools.ts, NOT_RUN_TURN_STOPPED",
    answer:
      "Not run: OpenBot stopped this task and no more tools run in it. Nothing was done.",
    kind: "stopped",
  },
  // the server: a built-in Bot's call that threw.
  {
    from: "native-approval.ts, a call that threw",
    answer: "Error: The subagent's model could not be reached.",
    kind: "failed",
    reason: "The subagent's model could not be reached.",
  },
  {
    from: "native-approval.ts, a call still waiting when the run was stopped",
    answer: "Error: The native tool run was stopped.",
    kind: "stopped",
  },
  {
    from: "native-approval.ts, a call aborted with its run",
    answer: `Error: ${ABORTED}`,
    kind: "stopped",
  },
  {
    from: "native-approval.ts, ALREADY_ANSWERED above the answer it had",
    answer: `This call was already made earlier in this conversation (the same call, with the same id), so it was not run again. What it answered then: ${JSON.stringify({ answer: "Healthy.", threadId: THREAD, steps: 2 })}`,
    kind: "finished",
  },
  // the server and the server: a carried turn's cut-off call.
  {
    from: "run-turn.ts, CUT_OFF_OUTCOME_UNKNOWN",
    answer:
      "Outcome unknown: this call was started, and the run was cut off before its result was recorded. Nobody knows whether it happened. If it only reads, make it again. If it changes something, do not make it again yet: read the app first to check whether the change is already there, and only make it if it is not.",
    kind: "cut-off",
  },
  {
    from: "run-turn.ts, CUT_OFF_OUTCOME_UNKNOWN behind the runtime's Error:",
    answer:
      "Error: Outcome unknown: this call was started, and the run was cut off before its result was recorded. Nobody knows whether it happened. If it only reads, make it again. If it changes something, do not make it again yet: read the app first to check whether the change is already there, and only make it if it is not.",
    kind: "cut-off",
  },
  // @copilotkit/shared finalize-events.ts: the runtime's stop finalizer, for each call still open.
  {
    from: "finalize-events.ts, stop",
    answer: JSON.stringify({
      status: "stopped",
      reason: "stop_requested",
      message: "Run stopped by user",
    }),
    kind: "stopped",
  },
  {
    from: "finalize-events.ts, stop with an interruption message",
    answer: JSON.stringify({
      status: "stopped",
      reason: "stop_requested",
      message: "The conversation was stopped.",
    }),
    kind: "stopped",
  },
  {
    from: "finalize-events.ts, a stream that ended with no terminal event",
    answer: JSON.stringify({
      status: "error",
      reason: "missing_terminal_event",
      message: "Run ended without emitting a terminal event",
    }),
    kind: "cut-off",
  },
  // the server: an answer ended at the drain's bound (`ANSWER_CUT_BY_RESTART`).
  {
    from: "runs-in-flight.ts, ANSWER_CUT_BY_RESTART through the finalizer",
    answer: JSON.stringify({
      status: "error",
      reason: "missing_terminal_event",
      message:
        "The Bot stopped part way because OpenBot restarted. Ask the Bot to carry on.",
    }),
    kind: "cut-off",
  },
  // shared/approval-outcomes.ts: every sentence the approval service answers a step with.
  { from: "approval-outcomes.ts", answer: DECLINED_BY_PERSON, kind: "refused" },
  { from: "approval-outcomes.ts", answer: ALREADY_WAITING, kind: "refused" },
  {
    from: "approval-outcomes.ts",
    answer: WITHDRAWN_APPROVALS_OFF,
    kind: "stopped",
  },
  {
    from: "approval-outcomes.ts",
    answer: WITHDRAWN_RULE_ALLOWS,
    kind: "stopped",
  },
  { from: "approval-outcomes.ts", answer: HANDLED_BY_PERSON, kind: "finished" },
  { from: "approval-outcomes.ts", answer: OUTCOME_UNKNOWN, kind: "cut-off" },
  { from: "approval-outcomes.ts", answer: NOT_DONE, kind: "refused" },
  {
    from: "approval-outcomes.ts",
    answer: NOT_RUN_WHILE_WAITING,
    kind: "stopped",
  },
  {
    from: "approval-outcomes.ts",
    answer: NOT_RUN_AFTER_FAILURE,
    kind: "stopped",
  },
  {
    from: "approval-outcomes.ts (and moved-on.ts, repair-history.ts)",
    answer: NOT_RUN_UNANSWERED,
    kind: "stopped",
  },
  {
    from: "approval-outcomes.ts",
    answer: notDoneOnRecheck(
      "The rule that allowed this was removed before it ran.",
    ),
    kind: "refused",
  },
  {
    from: "approval-outcomes.ts",
    answer: notCarriedOut("the store did not answer"),
    kind: "failed",
  },
  // The Claude Agent SDK harness wraps a failed result (`flaggedFailure`).
  {
    from: "agent-claude-sdk adapter.py, a flagged failure",
    answer: JSON.stringify({
      error: true,
      content: "The subagent's run could not be started.",
    }),
    kind: "failed",
  },
  {
    from: "Claude Code, a call it refused",
    answer:
      "<tool_use_error>InputValidationError: task is required</tool_use_error>",
    kind: "failed",
  },
];

test("every answer a subtask's call is given by a real producer reads as how it really ended", () => {
  for (const { from, answer, kind, reason } of PRODUCERS) {
    const ending = subtaskEnding(answer);
    expect({ from, kind: ending.kind }).toEqual({ from, kind });
    if (reason !== undefined) expect(ending.reason ?? "").toMatch(reason);
  }
});

test("no answer a real producer gives falls through to unrecognised", () => {
  const unread = PRODUCERS.filter(
    ({ answer }) => subtaskEnding(answer).kind === "unrecognised",
  ).map(({ from }) => from);
  expect(unread).toEqual([]);
});

/*
 * NOT STARTED IS NEVER BLOCKED. FOUND IN CANDIDATE 3 (EBNX14, 12 Dec 2026): helpers OpenBot's own
 * one-round rule declined were drawn as a red "Blocked". Only the person's or an admin's rule saying
 * no (`blocked`) is a block; every other code, no code (a server before them), and a code this app
 * doesn't know are not started, and a code it knows is handed on for the row's words.
 */
test("a subagent the server didn't start reads as not started with its reason's code, and only a real block as refused", () => {
  for (const code of NOT_STARTED_REASONS) {
    const ending = subtaskEnding(
      `Refused. No subagent was started (${code}): why.`,
    );
    expect({ code, ending }).toEqual({
      code,
      ending:
        code === "blocked"
          ? { kind: "refused", reason: "No subagent was started: why." }
          : { kind: "not-started", reason: "why.", notStarted: code },
    });
  }
  expect(
    subtaskEnding("Refused. No subagent was started: why.").notStarted,
  ).toBeUndefined();
  expect(
    subtaskEnding("Refused. No subagent was started (a-later-reason): why."),
  ).toEqual({ kind: "not-started", reason: "why." });
  // A refusal of anything else is still a refusal.
  expect(subtaskEnding("Refused. No task was started: why.").kind).toBe(
    "refused",
  );
});

test("a person's stop is never read as a failure, and an answer nobody gives is unrecognised, never failed", () => {
  expect(
    subtaskEnding(
      JSON.stringify({
        status: "stopped",
        reason: "stop_requested",
        message: "Run stopped by user",
      }),
    ).kind,
  ).toBe("stopped");
  for (const answer of [
    JSON.stringify({ report: "Plant garlic in season." }),
    "Done.",
    "",
    "{",
  ])
    expect(subtaskEnding(answer).kind).toBe("unrecognised");
});
