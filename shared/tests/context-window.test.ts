import { describe, expect, test } from "bun:test";
import {
  clearTriggerFor,
  contextWindowOf,
  MOST_TRIGGER_TOKENS,
  UNKNOWN_WINDOW_TRIGGER_TOKENS,
} from "../context-window";

/**
 * Where a long run starts clearing old tool results, on the windows models really have: at
 * Anthropic's default compaction trigger, 150,000 input tokens (platform.claude.com, Compaction at a
 * token threshold), whatever the window, and earlier on a window too small for that.
 *
 * FOUND ON OPENBOT CLOUD: a computer-use run on a 1M model sent 264,000 to 411,000 input tokens on
 * every one of its 384 steps, because the trigger followed the window up to 367,000.
 */
describe("where a long run clears its old tool results", () => {
  test("at 150,000 input tokens on any large window, never later", () => {
    expect(MOST_TRIGGER_TOKENS).toBe(150_000);
    // Opus 5.5, Sonnet 5.5, Gemini: 1M. GPT on a 400K or 1.05M window. A listing's 10M window.
    for (const window of [1_000_000, 1_050_000, 400_000, 272_000, 10_000_000])
      expect(clearTriggerFor(window)).toBe(150_000);
    // A 200K window: 150,000 too, below its limit less the turn's room.
    expect(clearTriggerFor(200_000)).toBe(150_000);
  });

  test("earlier on a window too small for that: near its limit, never past half of it", () => {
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
