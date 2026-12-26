import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  snapshotDroppedTurn,
  withDroppedTurnRestored,
} from "../src/lib/copilot/snapshot-removed";

const question: Message = { id: "user-1", role: "user", content: "bad" };
const words: Message = {
  id: "text-1",
  role: "assistant",
  content: "Checking the time.",
};
const call = {
  id: "call_1",
  type: "function" as const,
  function: { name: "openbot_current_time", arguments: "{}" },
};
const result: Message = {
  id: "result-1",
  role: "tool",
  toolCallId: "call_1",
  content: "12:00",
};

/*
 * A remote Bot's tool call starting inside an open text message, naming no parent: the snapshot
 * that ends the run carries the call and its result, and neither the question nor the words.
 */
const held: Message[] = [
  question,
  words,
  { id: "call_1", role: "assistant", toolCalls: [call] },
];
const snapshot: Message[] = [
  { id: "standing-role:bot", role: "system", content: "You are a Bot." },
  { id: "granted-tools:bot", role: "system", content: "Tools." },
  { id: "assistant-call_1", role: "assistant", toolCalls: [call] },
  result,
];

describe("snapshotDroppedTurn", () => {
  test("the question and the words a snapshot dropped are the turn's", () => {
    expect(snapshotDroppedTurn(held, snapshot)).toEqual([question, words]);
  });

  test("put back where they were, the thread sent on carries the question", () => {
    const dropped = snapshotDroppedTurn(held, snapshot);
    expect(
      withDroppedTurnRestored(snapshot, dropped, held).map(
        (message) => message.id,
      ),
    ).toEqual([
      "standing-role:bot",
      "granted-tools:bot",
      "user-1",
      "text-1",
      "assistant-call_1",
      "result-1",
    ]);
  });

  test("a snapshot that carries the whole turn drops nothing", () => {
    expect(snapshotDroppedTurn(held, [...held, result])).toEqual([]);
  });

  test("words handed back under a fresh id are not put back twice", () => {
    const handedBack: Message[] = [
      question,
      { id: "text-2", role: "assistant", content: "Checking the time." },
      { id: "assistant-call_1", role: "assistant", toolCalls: [call] },
      result,
    ];
    expect(snapshotDroppedTurn(held, handedBack)).toEqual([]);
  });

  test("older turns a snapshot leaves out stay out", () => {
    const earlier: Message = {
      id: "user-0",
      role: "user",
      content: "Earlier.",
    };
    const summary: Message = {
      id: "summary-1",
      role: "system",
      content: "Summary of earlier.",
    };
    expect(
      snapshotDroppedTurn([earlier, ...held], [summary, ...snapshot]),
    ).toEqual([question, words]);
  });
});
