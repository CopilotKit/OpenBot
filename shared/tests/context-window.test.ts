import { describe, expect, test } from "bun:test";
import {
  clearTriggerFor,
  contextWindowOf,
  UNKNOWN_WINDOW_TRIGGER_TOKENS,
} from "../context-window";

/**
 * Where a long run starts clearing old tool results, on the windows models really have, against
 * Claude Code's own numbers (code.claude.com, Model configuration): it compacts at the model's
 * limit, and on a 1M model at about 367,000 tokens of its 400K `auto` window.
 */
describe("where a long run clears its old tool results", () => {
  test("late, close to the window, as Claude Code compacts", () => {
    // Opus 5.5, Sonnet 5.5, Gemini: 1M. Claude Code's `auto` window, then 33K for the turn.
    expect(clearTriggerFor(1_000_000)).toBe(367_000);
    // GPT on a 400K window: the same point.
    expect(clearTriggerFor(400_000)).toBe(367_000);
    // A 200K window: near its limit, as Claude Code compacts a 200K model.
    expect(clearTriggerFor(200_000)).toBe(167_000);
    // A 128K model behind an OpenAI-compatible endpoint.
    expect(clearTriggerFor(128_000)).toBe(95_000);
    // A small local model: never past half its window.
    expect(clearTriggerFor(32_768)).toBe(16_384);
  });

  test("100,000, as before, where nobody says the window", () => {
    for (const unknown of [undefined, null, 0, -1, Number.NaN, "", "a lot", {}])
      expect(clearTriggerFor(unknown)).toBe(UNKNOWN_WINDOW_TRIGGER_TOKENS);
    expect(UNKNOWN_WINDOW_TRIGGER_TOKENS).toBe(100_000);
  });

  test("a window is read as a listing gives it, and nothing that is not one is believed", () => {
    expect(contextWindowOf(1_000_000)).toBe(1_000_000);
    expect(contextWindowOf("200000")).toBe(200_000);
    expect(contextWindowOf(131_072.5)).toBe(131_072);
    expect(contextWindowOf(512)).toBeUndefined();
    expect(contextWindowOf(1e12)).toBeUndefined();
    expect(contextWindowOf(Number.POSITIVE_INFINITY)).toBeUndefined();
  });
});
