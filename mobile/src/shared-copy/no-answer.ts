/**
 * Written by scripts/generate-mobile-shared.ts from shared/no-answer.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * A STEP'S ANSWER THAT NO TOOL AND NO BOT GAVE: the words a run's platform writes in place of a
 * result when the run ended with the step still open. Read once, here, by the web app (a step drawn
 * as cut off, `cutOffStep`), the phone (its copy, mobile/src/shared-copy/no-answer.ts, written by
 * scripts/generate-mobile-shared.ts) and the server (the calls a take over or a Stop cut, the
 * toolkit's `cutCalls`), so a step reads the same on every surface, whichever Bot ran it.
 *
 * Three of them, each its platform's own words:
 * - OpenBot's stand-in for a call whose run was cut off before its result was recorded (a server
 *   that restarted, a run that crashed): "Outcome unknown: this call was started, and the run was cut
 *   off…", sometimes as an error ("Error: Outcome unknown…").
 * - CopilotKit's stop closer: every call still open when a run is stopped is answered
 *   `{"status":"stopped","reason":"stop_requested",…}` (`createRunEventFinalizer` in
 *   @copilotkit/shared, `stopRequested`), by the Intelligence runner and by the browser's runner
 *   alike. After a stop the runner drops the Bot's own events, so a step a stop cut, whichever Bot
 *   ran it, carries this and nothing of the Bot's.
 * - The same finalizer for a stream that ended with no terminal event (nobody stopped it):
 *   `{"status":"error","reason":"missing_terminal_event",…}`.
 *
 * FOUND ON STAGING (1.5): a stock AG-UI Bot's step cut by a take over carried the stop closer, which
 * the app drew as the step's result, raw JSON with no Held mark, live and after a reload.
 *
 * `stopped`: the run was stopped (by the person, a take over, the turn's own stop). `cut-off`: the
 * run ended by nobody's choice. What the step then says (Stopped, held, interrupted) is the job's
 * to say, never the answer's (app/src/components/channels/cut-off-word.ts).
 */
export type NoAnswer = "stopped" | "cut-off";

/** How OpenBot's stand-in for an answer nobody gave begins. */
export const OUTCOME_UNKNOWN_OPENING =
  "Outcome unknown: this call was started, and the run was cut off";

/** Whether a step's answer is one its platform wrote in place of a result, and which. */
export function noAnswer(content: unknown): NoAnswer | null {
  if (typeof content !== "string") return null;
  const text = content.trimStart().replace(/^Error: /, "");
  if (text.startsWith(OUTCOME_UNKNOWN_OPENING)) return "cut-off";
  if (!text.startsWith("{")) return null;
  try {
    const answer = JSON.parse(text) as unknown;
    if (!answer || typeof answer !== "object" || Array.isArray(answer))
      return null;
    const { status, reason } = answer as Record<string, unknown>;
    if (status === "stopped" && reason === "stop_requested") return "stopped";
    if (status === "error" && reason === "missing_terminal_event")
      return "cut-off";
    return null;
  } catch {
    return null;
  }
}
