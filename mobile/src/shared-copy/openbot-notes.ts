/**
 * Written by scripts/generate-mobile-shared.ts from shared/openbot-notes.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * The notes OpenBot writes onto a tool's result for the model, and every app's way of reading a
 * result without them.
 *
 * Five notes reach a result today, and one result can be a pointer instead (below):
 * - on an app's answer the person's app draws as a card of its own (a calendar's events, emails):
 *   "Shown to the person as a card above your reply: 3 calendar events. …" (`SHOWN_CARD_OPENING`,
 *   the server), at the end of OpenBot's outcome line, as an answer's `openbot_note` field, or last;
 * - after the screen guide's answer, the definitions of the tools it named that the Bot doesn't hold
 *   ("The tools this answer names are not among the tools you can call directly: …",
 *   `GUIDE_TOOLS_OPENING`, the backend's `withGuideDefinitions`), to the end of the result;
 * - above a read the server answered again from earlier in the same run: "Already fetched earlier
 *   in this run with these same arguments, …" (`ALREADY_FETCHED`, the backend's
 *   the server);
 * - after a step's last result, when the run guard tells a Bot it is repeating itself:
 *   "[OpenBot: you are repeating yourself] …" (`STEER_MARK` and `steerNote`, the backend's
 *   the server);
 * - after a result that speaks of a card the app the Bot ran for doesn't draw (Slack, Teams, any
 *   AG-UI app that declared none): "No card is shown to the person for this. …"
 *   (`UNSEEN_CARD_OPENING`, the server), or, on an answer that is a JSON object, the same words as
 *   its `openbot_note` field. The conversation is still drawn here with its cards, and a card reads
 *   its result without it.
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

/** What the note after a result whose card wasn't drawn where the Bot ran starts with. */
export const UNSEEN_CARD_OPENING = "No card is shown to the person for this.";

/**
 * What the note on an app's answer that the person's app draws as its own card starts with
 * (`connector-results.ts`): what the card shows, so the Bot's words give the takeaway and don't list
 * it again, as ChatGPT's apps guidelines ask of a reply beside a widget.
 */
export const SHOWN_CARD_OPENING =
  "Shown to the person as a card above your reply:";

/**
 * What the definitions after the screen guide's answer start with: the tools it named that the Bot
 * holds no definition of, and how to call them (`withGuideDefinitions` in the backend's
 * tool-search.ts). They run to the end of the result.
 */
export const GUIDE_TOOLS_OPENING =
  "The tools this answer names are not among the tools you can call directly:";

const ALREADY_FETCHED = /^\s*Already fetched earlier in this run\b[^\n]*\n*/;
/** From its line to the end. */
const GUIDE_TOOLS_NOTE =
  /\n+The tools this answer names are not among the tools you can call directly:[\s\S]*$/;
/** One line, last. */
const STEER_NOTE = /\s*\[OpenBot: you are repeating yourself\][^\n]*\s*$/;
/** One line, last, after a blank line. */
const UNSEEN_CARD_NOTE =
  /\s*No card is shown to the person for this\.[^\n]*\s*$/;
/** At the end of OpenBot's outcome line, where `withNote` puts it on an app's answer. */
const SHOWN_CARD_ON_OUTCOME =
  /^((?:Ran|Partly ran|Already done): [^\n]*?) Shown to the person as a card above your reply:[^\n]*/;
/** Or one line, last, after a blank line, on an answer with no outcome line. */
const SHOWN_CARD_NOTE =
  /\s*Shown to the person as a card above your reply:[^\n]*\s*$/;

/** The field the server gives the card's note in an answer that is a JSON object (`withNote`). */
const NOTE_FIELD = "openbot_note";

/**
 * The text without its notes. The card's note is the tool's own text, so it is only ever inside an
 * encoding, never after one: read on encoded text, its pattern would run on through the closing quote.
 */
function withoutNotes(text: string, card = true): string {
  const outer = text
    .replace(ALREADY_FETCHED, "")
    .replace(STEER_NOTE, "")
    .replace(GUIDE_TOOLS_NOTE, "");
  if (!card) return outer;
  return (
    withoutNoteField(outer) ??
    outer
      .replace(SHOWN_CARD_ON_OUTCOME, "$1")
      .replace(SHOWN_CARD_NOTE, "")
      .replace(UNSEEN_CARD_NOTE, "")
  );
}

/**
 * A JSON object's answer without the card's note, which the server gives it as a field of its own,
 * or undefined when the text is not a JSON object. An object's text is never read by the note's
 * line pattern: the note is its last field, and the pattern ran on through the closing quote and
 * brace, so the answer was no longer JSON.
 *
 * FOUND IN THE FUSED CANDIDATE (12 Dec 2026): six of a Bot's eight subtasks drew "Ended", with no
 * step count. Each answer was the subtask's JSON with `openbot_note` last; cut there, no reader
 * could read it, so its row read as an answer nothing here knows.
 */
function withoutNoteField(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return undefined;
  const { [NOTE_FIELD]: note, ...answer } = parsed as Record<string, unknown>;
  return typeof note === "string" &&
    (note.startsWith(UNSEEN_CARD_OPENING) ||
      note.startsWith(SHOWN_CARD_OPENING))
    ? JSON.stringify(answer)
    : text;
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
  if (
    !text.includes(ALREADY_FETCHED_OPENING) &&
    !text.includes(STEER_MARK) &&
    !text.includes(UNSEEN_CARD_OPENING) &&
    !text.includes(SHOWN_CARD_OPENING) &&
    !text.includes(GUIDE_TOOLS_OPENING)
  )
    return text;
  // Inside the encoding first: read on the encoded text, a note's line runs on to the closing quote.
  const whole = encodedString(text);
  if (whole !== undefined) {
    const inner = withoutNotes(whole);
    return inner === whole ? text : JSON.stringify(inner);
  }
  const outer = withoutNotes(text, false);
  const after = encodedString(outer);
  if (after === undefined) return withoutNotes(outer);
  const inner = withoutNotes(after);
  return inner === after ? outer : JSON.stringify(inner);
}

/**
 * The call a result points to instead of repeating its answer, or undefined when it is an answer.
 *
 * The server answers a read whose answer is already in the model's view, word for word, with a short
 * pointer to that call ("[OpenBot: The answer to "…" is already in this conversation, word for word
 * as … (call_id "call_1"), and that answer is still in your view. Nothing new came back …]",
 * `guideReadAgain` and `alreadyShown` in the backend's already-shown.ts), as Claude
 * Code notes a skill already loaded rather than loading it again. The pointer is for the model: the
 * person sees the call's card drawn from the answer it points to.
 *
 * FOUND BY THE CARRY-ON RUN-GUARD JOURNEY (13 Dec 2026): a guide read the Bot repeated drew "Couldn't
 * be read", because the card read the pointer as the guide's answer.
 */
export function pointedCallId(text: string): string | undefined {
  // Read on every result on every chunk of a streaming turn: one that is no pointer costs a search.
  if (!text.includes("[OpenBot: ") || !text.includes("call_id"))
    return undefined;
  const plain = withoutOpenBotNotes(text);
  const whole = (encodedString(plain) ?? plain).trim();
  return POINTER.exec(whole)?.[1];
}

/**
 * The pointer's opening, as the backend writes it and reads it back (`POINTER` and `pointedTo` in
 * already-shown.ts, whose `resolvePointers` reads a pointer as its answer the same way).
 */
const POINTER =
  /^\[OpenBot: .* \(call_id "([^"]+)"[^)]*\), and that answer is still in your view\. Nothing new came back/;
