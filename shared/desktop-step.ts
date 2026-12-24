import { withoutOpenBotNotes } from "./openbot-notes";

/**
 * How a step on a person's Windows computer ended when it didn't simply happen: still waiting for the computer to
 * start, didn't happen, or nobody knows.
 */
export type DesktopStepEnding = "starting" | "failed" | "unknown";

/**
 * How a `desktop_*` step ended when it didn't simply happen, read from its answer as text (already out of the JSON
 * string the run may carry it in). Null for a step that happened, one with no answer yet, and any other tool.
 *
 * The server's Windows computer tools answer a step they didn't do in three ways: JSON with `ok: false` and
 * `notPerformed` (no computer yet, or `starting` while it boots), a refusal thrown as an error, which the runtime hands
 * on with `Error: ` in front (`app_not_allowed`, say), and JSON with `outcome: "unknown"` when the link closed after
 * the step may have been delivered. Read as an answer, each of them drew the step's done words ("Opened program") for
 * a step that opened nothing, in the web app and in OpenBot Mobile alike, so both read this one rule.
 */
export function desktopStepEnding(
  name: string,
  answer: string | undefined,
): DesktopStepEnding | null {
  if (!name.startsWith("desktop_") || answer === undefined) return null;
  const said = withoutOpenBotNotes(answer).trim();
  if (said.startsWith("Error: ")) return "failed";
  let parsed: unknown;
  try {
    parsed = JSON.parse(said);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const outcome = parsed as Record<string, unknown>;
  if (outcome.ok !== false) return null;
  if (outcome.outcome === "unknown") return "unknown";
  return outcome.starting === true ? "starting" : "failed";
}
