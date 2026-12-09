/**
 * The notes OpenBot writes onto a tool's result for the model, and every app's way of reading a
 * result without them.
 *
 * Two notes reach a result today:
 * - above a read the server answered again from earlier in the same run: "Already fetched earlier
 *   in this run with these same arguments, …" (`ALREADY_FETCHED`, the backend's
 *   `server/src/plugins/run-calls.ts`);
 * - after a step's last result, when the run guard tells a Bot it is repeating itself:
 *   "[OpenBot: you are repeating yourself] …" (`STEER_MARK` and `steerNote`, the backend's
 *   `toolkit/src/run-guard.ts`).
 *
 * They are the harness talking to the model, as a system reminder is in Claude Code; they are not the
 * tool's answer. FOUND IN THE PRODUCT (2026-12-09): a Bot asked `how_do_i` the same question again,
 * and its card drew "This didn't work" for a call that worked, because the tool's JSON no longer
 * started where the card read it. So every app reads a result through {@link withoutOpenBotNotes}
 * where it enters: the web app (`app/src/lib/plugins/tool-result.ts`) and OpenBot Mobile, through its
 * copy (`scripts/generate-mobile-shared.ts`).
 *
 * Declared at both ends, as a status code is: the server writes the note and this reads its opening.
 * A note added on the server needs its pattern here, and a row in the apps' tables
 * (`app/tests/openbot-notes-in-results.test.tsx`, `mobile/tests/tool-name-copy.test.ts`).
 */

/** The opening of the line above a read answered again: the opening only, as the run guard reads it. */
export const ALREADY_FETCHED_OPENING = "Already fetched earlier in this run";

/** What the run guard's note to a Bot repeating itself starts with. */
export const STEER_MARK = "[OpenBot: you are repeating yourself]";

const ALREADY_FETCHED = /^\s*Already fetched earlier in this run\b[^\n]*\n*/;
/** One line, last. */
const STEER_NOTE = /\s*\[OpenBot: you are repeating yourself\][^\n]*\s*$/;

function withoutNotes(text: string): string {
  return text.replace(ALREADY_FETCHED, "").replace(STEER_NOTE, "");
}

/** The string a JSON-encoded string holds, or undefined when the text is not one. */
function encodedString(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith('"')) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return typeof parsed === "string" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A result without the notes OpenBot wrote onto it for the model.
 *
 * Read wherever a note sits: on the text, or on the text inside a JSON-encoded string, the steer
 * inside the encoding or after it (as the built-in engine appends it to the stored text). An encoded
 * string is encoded again, so a reader that decodes it still can. Only a note at the very start or
 * the very end is taken: an app that quotes one in its own answer keeps it, and a refusal marker or a
 * failure's opening, at the start of the tool's own answer, still is.
 */
export function withoutOpenBotNotes(text: string): string {
  // Every result is read on every chunk of a streaming turn: one with no note costs a search, no more.
  if (!text.includes(ALREADY_FETCHED_OPENING) && !text.includes(STEER_MARK))
    return text;
  // Inside the encoding first: read on the encoded text, a note's line runs on to the closing quote.
  const whole = encodedString(text);
  if (whole !== undefined) {
    const inner = withoutNotes(whole);
    return inner === whole ? text : JSON.stringify(inner);
  }
  const outer = withoutNotes(text);
  const after = encodedString(outer);
  if (after === undefined) return outer;
  const inner = withoutNotes(after);
  return inner === after ? outer : JSON.stringify(inner);
}
