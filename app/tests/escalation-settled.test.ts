import { describe, expect, test } from "bun:test";
import { NOT_ASKED, PUT_TO } from "@openbot/shared/handoff-markers";
import { settledInstead } from "../src/lib/copilot/escalation-tool";

/**
 * A question the Bot could settle itself is put to nobody, and the transcript draws nothing for it.
 *
 * FOUND IN THE RE-MEASURE AGAINST CLAUDE (2026-12-04): a Bot drafting a follow-up asked which call
 * to write about. The server now answers a question like that "Not asked: ..." and the Bot chooses
 * and says which in its reply. Drawn as "Asked you" with Blocked on it, the line read as a question
 * the person had missed, so it is drawn as nothing. Every other answer is drawn as before.
 */
describe("a question settled instead of asked", () => {
  const notAsked = `${NOT_ASKED}a draft is the person's to look over, so take the most recent call with a transcript and say which.`;

  test("is recognised as the server sends it, encoded or not", () => {
    expect(settledInstead(notAsked)).toBe(true);
    // A server tool's answer reaches the transcript JSON-encoded.
    expect(settledInstead(JSON.stringify(notAsked))).toBe(true);
  });

  test("a question put to the person, a refusal and one still running are drawn as before", () => {
    expect(
      settledInstead(
        `${PUT_TO}the person in this conversation. End your turn now.`,
      ),
    ).toBe(false);
    expect(
      settledInstead(
        "That was not put to anybody: say what you need a person to answer.",
      ),
    ).toBe(false);
    expect(settledInstead(undefined)).toBe(false);
  });
});
