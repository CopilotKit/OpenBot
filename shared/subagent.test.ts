import { expect, test } from "bun:test";
import {
  ANSWERED_DIRECTLY,
  readSubagentResult,
  subagentThreadId,
} from "./subagent";

/*
 * The server and the browser find a subagent's thread the same way, from the conversation and the
 * call, so the browser can show its steps before its result exists. Pinned against a thread id this
 * deployment minted (`channels/thread-identity.ts`) and a call id as OpenAI writes one.
 */
const parent = "55569917-dab5-8e00-871d-f32189296876";
const call = "call_Lo8pMYCXoxGTh7qG1TKwnUMB";

test("a subagent's thread is derived, not minted, and is its own", async () => {
  const thread = await subagentThreadId(parent, call);
  expect(await subagentThreadId(parent, call)).toBe(thread);
  expect(await subagentThreadId(parent, "call_other")).not.toBe(thread);
  expect(thread).not.toBe(parent);
  // A version 8 UUID carrying its conversation's deployment fingerprint, as every thread here does.
  expect(thread).toMatch(
    /^55569917-dab5-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
});

test("a result is read back from the tool message as the store holds it", () => {
  const stored = JSON.stringify(
    JSON.stringify({ answer: "Healthy.", threadId: "t", steps: 2 }),
  );
  expect(readSubagentResult(stored)).toEqual({
    answer: "Healthy.",
    threadId: "t",
    steps: 2,
  });
  expect(readSubagentResult("Refused. No subagent was started.")).toBeNull();
});

test("a partial result names the limit it reached and its model steps; a limit this app doesn't know is dropped, not the result", () => {
  const partial = {
    answer: "Found two.",
    threadId: "t",
    steps: 50,
    partial: true as const,
    limit: "tool_calls" as const,
    modelSteps: 12,
  };
  expect(readSubagentResult(JSON.stringify(partial))).toEqual(partial);
  const { limit: _limit, ...rest } = partial;
  expect(
    readSubagentResult(JSON.stringify({ ...partial, limit: "moon_phase" })),
  ).toEqual(rest);
});

test("a result that answered without calling a tool carries no count, and is read all the same", () => {
  const stored = JSON.stringify(
    JSON.stringify({
      answer: "PONG",
      threadId: "t",
      worked: ANSWERED_DIRECTLY,
    }),
  );
  expect(readSubagentResult(stored)).toEqual({
    answer: "PONG",
    threadId: "t",
    worked: "Answered directly",
  });
  expect(
    readSubagentResult(
      JSON.stringify({ answer: "x", threadId: "t", steps: "2" }),
    ),
  ).toBeNull();
});

test("a result names the Bot a subagent ran as, and a malformed one is not read", () => {
  expect(
    readSubagentResult(
      JSON.stringify({ answer: "Done.", threadId: "t", bot: "Designer" }),
    ),
  ).toEqual({ answer: "Done.", threadId: "t", bot: "Designer" });
  expect(
    readSubagentResult(
      JSON.stringify({ answer: "Done.", threadId: "t", bot: 1 }),
    ),
  ).toBeNull();
});

test("a result names the model a subagent was given, and an older result without one still reads", () => {
  expect(
    readSubagentResult(
      JSON.stringify({
        answer: "Done.",
        threadId: "t",
        steps: 3,
        model: "Claude Opus 5.5",
      }),
    ),
  ).toEqual({
    answer: "Done.",
    threadId: "t",
    steps: 3,
    model: "Claude Opus 5.5",
  });
  expect(
    readSubagentResult(JSON.stringify({ answer: "Done.", threadId: "t" })),
  ).toEqual({ answer: "Done.", threadId: "t" });
  expect(
    readSubagentResult(
      JSON.stringify({ answer: "Done.", threadId: "t", model: 5 }),
    ),
  ).toBeNull();
});
