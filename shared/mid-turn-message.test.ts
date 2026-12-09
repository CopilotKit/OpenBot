import { describe, expect, test } from "bun:test";
import {
  asTheyWrote,
  forTheModel,
  isMidTurnMessage,
  midTurnIdOf,
  midTurnMessageId,
  midTurnNote,
  midTurnWords,
} from "./mid-turn-message";

/*
 * The words a model reads for a message the person sent while the Bot worked, and the words every
 * screen draws for it. One is the other wrapped, and nothing else may change between them: a screen
 * that drew the wrapper, or a model sent the person's words twice wrapped, is the failure.
 */

const SAID = "Use the Q3 numbers, not Q2.\nAnd skip the chart.";

describe("a message sent mid-turn", () => {
  test("reaches the model in Claude Code's words, with the person's words inside unchanged", () => {
    expect(midTurnNote(SAID)).toBe(
      "<system-reminder>\nThe user sent a new message while you were working:\nUse the Q3 numbers, not Q2.\nAnd skip the chart.\n\nAddress the message above as you continue this turn.\n</system-reminder>",
    );
    expect(midTurnWords(midTurnNote(SAID))).toBe(SAID);
    // Words that were never wrapped are the words.
    expect(midTurnWords(SAID)).toBe(SAID);
  });

  test("is known by its id, and only by its id", () => {
    const id = midTurnMessageId("3c9e1f2a");
    expect(id).toBe("mid-turn-3c9e1f2a");
    expect(isMidTurnMessage({ id })).toBe(true);
    expect(midTurnIdOf(id)).toBe("3c9e1f2a");
    expect(isMidTurnMessage({ id: "3c9e1f2a" })).toBe(false);
    expect(midTurnIdOf("3c9e1f2a")).toBeUndefined();
  });

  test("is wrapped once for the model, however many steps send it", () => {
    const conversation = [
      { id: "m1", role: "user", content: "Weigh the crates." },
      { id: midTurnMessageId("a"), role: "user", content: SAID },
    ];
    const once = forTheModel(conversation);
    expect(once[0]).toBe(conversation[0]);
    expect(once[1]?.content).toBe(midTurnNote(SAID));
    expect(forTheModel(once)[1]?.content).toBe(midTurnNote(SAID));
    // Nothing to wrap: the same conversation, not a copy.
    expect(forTheModel([conversation[0]])).toEqual([conversation[0]]);
  });

  test("is kept and drawn in the person's words, even when a Bot hands it back wrapped", () => {
    const handedBack = [
      { id: "m1", role: "user", content: "Weigh the crates." },
      { id: midTurnMessageId("a"), role: "user", content: midTurnNote(SAID) },
    ];
    expect(asTheyWrote(handedBack)[1]?.content).toBe(SAID);
    const plain = [{ id: midTurnMessageId("a"), role: "user", content: SAID }];
    expect(asTheyWrote(plain)).toBe(plain);
  });
});
