/**
 * WHEN A LONG RUN CLEARS ITS OLD TOOL RESULTS: LATE, CLOSE TO THE MODEL'S OWN CONTEXT WINDOW.
 *
 * Every engine keeps a long task inside the model's window the same way: past a number of input
 * tokens, old tool results are cleared to a note naming their call, and read back on demand
 * (`recall_earlier_results`). That number was 100,000 for every model, Anthropic's API default for
 * context editing. On a model with a 1M window it cleared what a Bot had read long before it had to:
 * Claude Code on the same model keeps everything until about 367,000.
 *
 * So the number follows the window of the model the run is on, wherever it is known, the way Claude
 * Code sets its own (code.claude.com, Model configuration, "Default auto-compact thresholds"):
 * - it acts near the window, leaving room for the turn's answer: a 200K window at about 167K, as
 *   Claude Code compacts at the model's limit;
 * - on a larger window it stops at Claude Code's `auto` window, 400K, at about 367K. Anthropic
 *   tunes that "for the best cost and performance": every step sends the whole conversation, so a
 *   step at 900K costs more than twice one at 400K, and the cleared results are still a recall
 *   away. It stays as a cost guard;
 * - a window too small for that room clears at half of it.
 *
 * Where the window is not known (a model no listing or catalogue names, a connected Bot that does
 * not declare one), it is 100,000, as before: early enough for any current model, and a request a
 * provider still refuses as too long is cleared harder and asked again on every engine.
 *
 * One rule, read by every engine that clears: the built-in agent, the server's room for every Bot
 * over AG-UI, and the LangGraph engine. The Claude Agent SDK engine keeps the same numbers in
 * Python (`agent-claude-sdk/src/replay.py`).
 */

/** Past this many input tokens old tool results are cleared, when the model's window is unknown. */
export const UNKNOWN_WINDOW_TRIGGER_TOKENS = 100_000;

/**
 * The most of a window a run fills before clearing, however large the window: Claude Code's `auto`
 * window on a model with a 1M window.
 */
export const AUTO_WINDOW_TOKENS = 400_000;

/**
 * Kept free below the window when clearing starts: the turn's answer and its next steps. Claude
 * Code's numbers leave the same, about 367K on its 400K window and about 967K on a full 1M.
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

/** Past how many input tokens a run on a model with this window clears its old tool results. */
export function clearTriggerFor(window: unknown): number {
  const tokens = contextWindowOf(window);
  if (tokens === undefined) return UNKNOWN_WINDOW_TRIGGER_TOKENS;
  const filled = Math.min(tokens, AUTO_WINDOW_TOKENS);
  return Math.max(filled - WINDOW_RESERVE_TOKENS, Math.floor(filled / 2));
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
