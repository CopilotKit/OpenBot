import { describe, expect, test } from "bun:test";
import {
  clearTriggerFor,
  contextWindowOf,
  MOST_TRIGGER_TOKENS,
  priceCliffTokens,
  UNKNOWN_WINDOW_TRIGGER_TOKENS,
} from "../context-window";
import { MODEL_CALL_ROUTES } from "../model-call-policy";

/**
 * Where a long run starts clearing old tool results, on the windows models really have: at
 * Anthropic's default compaction trigger, 150,000 input tokens (platform.claude.com, Compaction at a
 * token threshold), whatever the window, and earlier on a window too small for that.
 *
 * FOUND ON OPENBOT CLOUD: a computer-use run on a 1M model sent 264,000 to 411,000 input tokens on
 * every one of its 384 steps, because the trigger followed the window up to 367,000.
 */
describe("where a long run clears its old tool results", () => {
  test("at the most a run sends on any large window, never later", () => {
    // Held at 100,000 for now; 150,000 (Anthropic's default compaction trigger) is the one-line change.
    expect(MOST_TRIGGER_TOKENS).toBe(100_000);
    // Opus 5.5, Sonnet 5.5, Gemini: 1M. GPT on a 400K or 1.05M window. A listing's 10M window.
    for (const window of [1_000_000, 1_050_000, 400_000, 272_000, 10_000_000])
      expect(clearTriggerFor(window)).toBe(MOST_TRIGGER_TOKENS);
    // A 200K window: the most too, below its limit less the turn's room.
    expect(clearTriggerFor(200_000)).toBe(MOST_TRIGGER_TOKENS);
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

/**
 * A step never reaches the price the provider charges past a prompt size (`price_cliffs` in
 * model-call-policy.json): Grok 4 bills every token of a request at twice the rate from 200,000
 * prompt tokens (docs.x.ai Pricing), Claude Haiku 5.5 from 100,000. Held against the table itself,
 * so a cliff that moves, or a trigger that moves, can't let a step through.
 */
describe("no step crosses a model's price cliff", () => {
  const WINDOWS = [
    undefined,
    32_768,
    128_000,
    200_000,
    256_000,
    500_000,
    1_000_000,
    2_000_000,
  ];
  // A step adds at most the turn's room before the next check (WINDOW_RESERVE_TOKENS).
  const STEP = 33_000;

  test("every cliff in the table, on every window, is kept a step below", () => {
    let checked = 0;
    for (const route of Object.values(MODEL_CALL_ROUTES))
      for (const cliff of route.price_cliffs) {
        for (const window of WINDOWS)
          expect(
            clearTriggerFor(window, cliff.above_input_tokens) + STEP,
          ).toBeLessThanOrEqual(cliff.above_input_tokens);
        checked++;
      }
    // Grok on xAI and Haiku on Anthropic's API at least.
    expect(checked).toBeGreaterThanOrEqual(2);
    // And a call is read its cliff from the route it takes.
    expect(
      priceCliffTokens({ baseUrl: "https://api.x.ai/v1", model: "grok-4.7" }),
    ).toBe(200_000);
    expect(
      priceCliffTokens({ provider: "anthropic", model: "claude-haiku-5-5" }),
    ).toBe(100_000);
  });

  test("a Grok call on xAI clears by the most a run sends today, and stays under the cliff wherever it moves", () => {
    const grok = priceCliffTokens({
      baseUrl: "https://api.x.ai/v1",
      model: "grok-4.7",
    });
    expect(grok).toBe(200_000);
    expect(clearTriggerFor(1_000_000, grok)).toBe(MOST_TRIGGER_TOKENS);
    for (const moved of [100_000, 120_000, 160_000, 180_000, 200_000, 300_000])
      expect(clearTriggerFor(2_000_000, moved) + STEP).toBeLessThanOrEqual(
        moved,
      );
    // A model with no cliff clears as before.
    expect(
      priceCliffTokens({
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-5.4-mini",
      }),
    ).toBeUndefined();
    expect(clearTriggerFor(1_000_000, undefined)).toBe(MOST_TRIGGER_TOKENS);
  });

  test("OpenAI's long-context price from 272,000 input tokens is far past where a GPT-6 run clears", () => {
    // developers.openai.com Pricing: past 272K input tokens the whole request costs twice the input
    // rate, on gpt-6.x and gpt-5.4 to 5.6, and on Bedrock the same (read 2026-12-12).
    for (const question of [
      { baseUrl: "https://api.openai.com/v1", model: "gpt-6.1-sol" },
      { provider: "openai", model: "gpt-5.6-sol" },
      {
        baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com",
        model: "us.openai.gpt-6.1-sol",
      },
    ]) {
      const cliff = priceCliffTokens(question);
      expect(cliff).toBe(272_000);
      expect(clearTriggerFor(922_000, cliff)).toBe(MOST_TRIGGER_TOKENS);
    }
    // Gemini 3.1 Pro Preview from 200,000 (ai.google.dev Pricing, read 2026-12-12).
    expect(
      priceCliffTokens({ provider: "google", model: "gemini-3.1-pro-preview" }),
    ).toBe(200_000);
    expect(
      priceCliffTokens({ provider: "google", model: "gemini-4-neon" }),
    ).toBeUndefined();
  });
});
