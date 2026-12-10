import type { RunStopReason } from "@/lib/api/generated/model";

/*
 * A run OpenBot stopped before its Bot finished: a routine's, a goal's, a task's turn or a proactive
 * check, stopped at the step limit of a run nobody watches or because the Bot kept repeating itself.
 * It is its own outcome, never a success and never a failure, as Claude Code ends a run that reached
 * its turn limit with its own result (`error_max_turns`) and the OpenAI Agents SDK with its own
 * exception (`MaxTurnsExceeded`). What the Bot got done is in the conversation, and a reply there
 * carries it on, so it is drawn in the tone of what needs the person.
 *
 * One place for the words, so every list, page and card says a stop alike.
 */

/**
 * A stop in a few words, by why: the step limit, a Bot that kept repeating itself, or one whose last
 * steps kept turning up nothing new. Each reason has its own words, since the server's sentence
 * under them says which: "kept repeating" over "kept turning up nothing new" read as two different
 * stops (found in the product, 2026-12-09). A reason a newer server sends that this app doesn't know
 * is a plain stop. Never a word about raising the limit: it is fixed.
 */
export function stoppedLabel(reason: RunStopReason | null | undefined): string {
  if (reason === "step_limit") return "Stopped at the step limit";
  if (reason === "repeating") return "Stopped: kept repeating";
  if (reason === "no_progress") return "Stopped: no progress";
  return "Stopped";
}

/** A text's first sentence, its spaces made one. */
function opening(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const end = flat.search(/[.!?](?:\s|$)/);
  return end === -1 ? flat : flat.slice(0, end + 1);
}

/**
 * A stopped run's reply without OpenBot's note on the stop at its end, for a page that says the stop
 * itself, from the run's own sentence (`error`).
 *
 * FOUND IN THE PRODUCT (2026-12-09): a goal's run read its reason, then the Bot's reply, then the
 * same stop said again. The note OpenBot leaves in the conversation is a message of its own, and a
 * server that read the run's reply off the conversation took the note in with it (and kept it in the
 * goal's last result). That server answers for a year, and a stored last result for longer, so the
 * app reads the note off.
 *
 * By structure, never by its words: the note is the reply's last line, and it opens with the same
 * sentence as the run's own (the note and `error` then go on to different ways on, so they are
 * never equal whole). Any other last line, a reply with no stop, and a stop with no sentence are left
 * as they are.
 */
export function withoutStopNote(
  reply: string,
  stopSentences: readonly (string | null | undefined)[],
): string {
  const openings = new Set(
    stopSentences
      .map((said) => (said ? opening(said) : ""))
      .filter((said) => said !== ""),
  );
  if (openings.size === 0) return reply;
  const lines = reply.trimEnd().split("\n");
  const last = lines.at(-1);
  if (last === undefined || !openings.has(opening(last))) return reply;
  return lines.slice(0, -1).join("\n").trimEnd();
}

/** The status the server gives a run OpenBot stopped (routine and goal runs, tasks, a check's Bot). */
export const STOPPED_STATUS = "stopped";

/**
 * Whether a proactive check's last run was stopped by OpenBot. Its outcome is `failed` (the outcome
 * is a closed list), and `stopReason` set is what says it was a stop and not a failure.
 */
export function checkStopped(
  run:
    | { outcome: string; stopReason?: RunStopReason | null }
    | null
    | undefined,
): boolean {
  return run?.outcome === "failed" && Boolean(run.stopReason);
}
