/**
 * WHEN A LONG RUN CLEARS ITS OLD TOOL RESULTS: AT 150,000 INPUT TOKENS, OR EARLIER ON A SMALL WINDOW.
 *
 * Every engine keeps a long task inside a bound the same way: past a number of input tokens, old
 * tool results are cleared to a note naming their call, and read back on demand
 * (`recall_earlier_results`). Every step of a run sends the whole conversation, so that number is
 * also what every step of a long run costs.
 *
 * FOUND ON OPENBOT CLOUD, 11 Dec 2026: a person's computer-use run on a model with a 1M window made
 * 384 model calls in 28 minutes, each between 264,000 and 411,000 input tokens: 126M tokens for
 * one run. The number then followed the model's window up to Claude Code's 400K `auto`
 * window, about 367,000 on a 1M model; clearing took it down to 60% of that and it grew back, so
 * every step of a long run sent a quarter of a million tokens and more.
 *
 * So it is the leaders' default, whatever the window (searched 11 Dec 2026):
 * - Anthropic's compaction starts at 150,000 input tokens by default (platform.claude.com, Compaction
 *   at a token threshold), and its context editing clears tool results from 100,000
 *   (platform.claude.com, Context editing).
 * - OpenAI's Responses API compaction has no default; every example in its guide sets
 *   `compact_threshold` to 200,000 (developers.openai.com, Compaction).
 * - Claude Code, Codex, Gemini CLI and Cursor compact later, near the window (Claude Code at about
 *   367,000 on a 1M model, "for the best cost and performance"), but each replaces the conversation
 *   with a short summary, so the steps after it start small. Clearing keeps 60% of the trigger and
 *   every call, so it must start earlier to cost the same.
 * - On a window too small for 150,000, near its limit as Claude Code compacts there, and never past
 *   half of it.
 *
 * Where the window is not known (a model no listing or catalogue names, a connected Bot that does
 * not declare one), it is 100,000, Anthropic's context editing default, as before. A request a
 * provider still refuses as too long is cleared harder and asked again on every engine.
 *
 * One rule, read by every engine that clears: the built-in agent, the server's room for every Bot
 * over AG-UI, and the LangGraph engine. The Claude Agent SDK engine keeps the same numbers in
 * Python (`agent-claude-sdk/src/replay.py`).
 */

import { priceCliff, type RouteQuestion, routeFor } from "./model-call-policy";

/** Past this many input tokens old tool results are cleared, when the model's window is unknown. */
export const UNKNOWN_WINDOW_TRIGGER_TOKENS = 100_000;

/**
 * The most input tokens a run sends on a step before it clears, however large the window:
 * Anthropic's default compaction trigger.
 */
export const MOST_TRIGGER_TOKENS = 150_000;

/**
 * Claude Code's `auto` window on a model with a 1M window (code.claude.com, Model configuration).
 * No longer where a run clears ({@link MOST_TRIGGER_TOKENS} is): kept for what sizes the history a
 * run is handed, which is far more than any request carries.
 */
export const AUTO_WINDOW_TOKENS = 400_000;

/**
 * Kept free below a small window when clearing starts: the turn's answer and its next steps, as
 * Claude Code leaves about 33,000 below the window it compacts at.
 */
export const WINDOW_RESERVE_TOKENS = 33_000;

/** The largest window believed: anything past it is a mistake in a listing, not a model. */
const LARGEST_WINDOW_TOKENS = 100_000_000;

/** A context window in tokens, or undefined for anything that is not one. */
export function contextWindowOf(value: unknown): number | undefined {
  const tokens = typeof value === "string" ? Number(value) : value;
  return typeof tokens === "number" &&
    Number.isFinite(tokens) &&
    tokens >= 1_000 &&
    tokens <= LARGEST_WINDOW_TOKENS
    ? Math.floor(tokens)
    : undefined;
}

/**
 * Past how many input tokens a run on a model with this window clears its old tool results.
 *
 * AND NEVER SO LATE THAT A STEP CROSSES THE MODEL'S PRICE CLIFF, where it has one
 * (`priceCliffTokens`): past it the provider bills every token of the whole request at a higher
 * rate (xAI's Grok 4 models from 200,000 prompt tokens, docs.x.ai Pricing; Claude Haiku 5.5 from
 * 100,000, platform.claude.com Pricing; both read 2026-12-11). A step can add a turn's answer and
 * its next results before the next check, so the clearing starts that far below the cliff, as it
 * starts that far below a small window. Read from the provider table, so the rule holds if either
 * number moves.
 */
export function clearTriggerFor(
  window: unknown,
  priceCliffTokens?: number,
): number {
  const tokens = contextWindowOf(window);
  const byWindow =
    tokens === undefined
      ? UNKNOWN_WINDOW_TRIGGER_TOKENS
      : Math.min(
          MOST_TRIGGER_TOKENS,
          Math.max(tokens - WINDOW_RESERVE_TOKENS, Math.floor(tokens / 2)),
        );
  const cliff = contextWindowOf(priceCliffTokens);
  return cliff === undefined
    ? byWindow
    : Math.min(
        byWindow,
        Math.max(cliff - WINDOW_RESERVE_TOKENS, Math.floor(cliff / 2)),
      );
}

/**
 * The input size past which this model, on the route its call takes, is billed at a higher rate for
 * the whole request (shared/model-call-policy.json `price_cliffs`), or undefined where it has none.
 * What {@link clearTriggerFor} keeps every step under.
 */
export function priceCliffTokens(question: RouteQuestion): number | undefined {
  return priceCliff(routeFor(question), question.model)?.above_input_tokens;
}

/**
 * How OpenBot tells an engine it runs the window of the model it chose for the run, beside
 * `openbotModel` in `forwardedProps`. A stock AG-UI agent ignores it.
 */
export const CONTEXT_WINDOW_PROP = "openbotContextWindow";

/**
 * How a Bot's endpoint declares its model's window in its AG-UI capabilities, under the extension
 * point AG-UI keeps for applications: `{"custom": {"openbot.contextWindow": {"tokens": 1000000}}}`.
 * OpenBot then clears what it sends that Bot at the same point as for its own engines.
 */
export const CONTEXT_WINDOW_CAPABILITY = "openbot.contextWindow";
