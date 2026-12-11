import { expect, test } from "bun:test";
import { isDecisionTool } from "./decision-tools";
import {
  RUN_PAUSED_TOOL,
  runPausedAnswer,
  runPausedAnswerOf,
  runPausedArgsOf,
} from "./run-paused";
import { OWN_TOOL_NAMES } from "./tool-name";
import { drawnTooEarlyAnswer, NOT_ASKED } from "./tool-steps";

/**
 * The paused-run card is one contract read from every side: the server puts the call on the run, the
 * apps draw it and answer it, a chat surface answers it from its buttons. These pin the contract
 * itself, so a change on one side breaks here first.
 */

test("a paused run's call is a decision call the person answers, in OpenBot's own namespace", () => {
  expect(RUN_PAUSED_TOOL).toBe("openbot_run_paused");
  expect(isDecisionTool(RUN_PAUSED_TOOL)).toBe(true);
  expect(OWN_TOOL_NAMES).toContain(RUN_PAUSED_TOOL);
  expect(drawnTooEarlyAnswer(RUN_PAUSED_TOOL)).toBe(NOT_ASKED);
});

test("its arguments are read whole from JSON, and anything else is not one", () => {
  const args = {
    reason: "step_limit",
    verdict: "looping",
    summary: "s",
    repeated: "r",
    steps: 100,
  };
  expect(runPausedArgsOf(JSON.stringify(args))).toEqual(args as never);
  expect(
    runPausedArgsOf({
      reason: "cost_limit",
      verdict: "found",
      summary: "s",
      found: "f",
      steps: 12,
      inputTokens: 4_000_000,
    }),
  ).toEqual({
    reason: "cost_limit",
    verdict: "found",
    summary: "s",
    found: "f",
    steps: 12,
    inputTokens: 4_000_000,
  });
  // Empty texts are left out, so an app never draws an empty section.
  expect(
    runPausedArgsOf({
      reason: "step_limit",
      verdict: "progressing",
      summary: "s",
      found: " ",
      steps: 3,
    }),
  ).toEqual({
    reason: "step_limit",
    verdict: "progressing",
    summary: "s",
    steps: 3,
  });
  expect(runPausedArgsOf({ reason: "other", verdict: "found" })).toBeNull();
  expect(runPausedArgsOf("not json")).toBeNull();
  expect(runPausedArgsOf(null)).toBeNull();
});

test("the answer an app sends is the answer the server reads; a stand-in result is no answer", () => {
  expect(runPausedAnswerOf(runPausedAnswer("keep_going"))).toEqual({
    choice: "keep_going",
  });
  expect(runPausedAnswerOf(runPausedAnswer("stop"))).toEqual({
    choice: "stop",
  });
  expect(runPausedAnswerOf({ choice: "stop" })).toEqual({ choice: "stop" });
  expect(runPausedAnswerOf('{"choice":"look"}')).toBeNull();
  expect(runPausedAnswerOf("Not run: the person did not answer.")).toBeNull();
  expect(runPausedAnswerOf('{"waiting":true}')).toBeNull();
});
