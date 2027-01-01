/**
 * Written by scripts/generate-mobile-shared.ts from shared/app-note.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * AN APP NOTE: A MESSAGE IN THE PERSON'S ROLE THAT THE PERSON NEVER WROTE.
 *
 * OpenBot, and each engine, sometimes adds a user-role message of its own: a reminder to say a line,
 * a nudge to carry on, a note that the answer reached its output limit, a note that earlier steps
 * were left out to make room, a summary of what came before, a helper's notice, a wrap-up or steer
 * note, a quoted row. Code that finds "the person's latest message", or where their turn began, by
 * role alone read such a note as the person speaking again.
 *
 * FOUND ON A 300-STEP TURN: a progress reminder sent as a user message mid-turn made the room
 * (context-room.ts) start a new turn at the note. Everything before it read as an earlier turn, so no
 * old step was ever left out again, and the provider refused the turn 62 times instead of once.
 *
 * WHAT THE LEADERS DO (checked 15 Dec 2026), AND SO WHAT THIS DOES:
 * - Claude Code marks every user-role entry its harness adds, two ways: a flag on the entry its own
 *   code reads (`isMeta`), and `<system-reminder>` tags around the text, which the model reads. A
 *   reminder mid-turn sits as its own text block beside the tool results, never inside a result.
 * - The Claude Agent SDK wraps its own reminders in the same tags, which Claude is trained to read as
 *   guidance from the system, not the person.
 * - AG-UI (docs.ag-ui.com/concepts/metadata): every message has an open `metadata` object; the
 *   `ag-ui` key is the protocol's, every other key the application's, prefixed with its name.
 *
 * So every app note carries all three marks it can: `metadata["openbot.appNote"]`, its text wrapped
 * in `<system-reminder>` tags, and an OpenBot id where it has one. Any ONE is enough to know it,
 * because frameworks drop fields: a conversion may drop metadata, a plan rewrites ids, and plain
 * dicts may lose both. The wrapped text survives everything.
 *
 * NOT app notes, on purpose: an instruction turn (`openbot-instruction:` ids: routines, check-ins,
 * tasks, follow-ups, goal runs), a handoff or group ask, a helper's task, the answer to a question,
 * and the person's own words sent mid-turn (`mid-turn-` ids). Each of those is the turn's ask.
 *
 * shared/app_note.py is the same rule in Python; both read the cases in app-note-cases.json.
 * Plain TypeScript, no imports: the engines and the server all read it.
 */

/** The key an app note's AG-UI `metadata` carries its mark under. */
export const APP_NOTE_KEY = "openbot.appNote";

/** The version of the mark. */
export const APP_NOTE_VERSION = 1;

/**
 * What an app note is for. Kinds in use: progress-reminder, no-rush, carry-on, output-limit,
 * continue, left-out, earlier-left-out, helper-notice, wrap-up, steer, silent-ending, ending-check,
 * tool-images, bot-answer, quoted-row, memory, summary, last-step.
 */
export type AppNoteKind = string;

export const SYSTEM_REMINDER_OPEN = "<system-reminder>";
export const SYSTEM_REMINDER_CLOSE = "</system-reminder>";

/** The id prefixes OpenBot gives its own notes. */
export const APP_NOTE_ID_PREFIXES = [
  "openbot-send-back:",
  "openbot-silent-ending:",
  "openbot:",
] as const;

/**
 * Ids that are never an app note, whatever the text: the person's words sent mid-turn (which reach
 * the model wrapped in system-reminder tags) and a turn's ask (routines, check-ins, tasks, goal runs).
 */
export const NEVER_NOTE_ID_PREFIXES = [
  "mid-turn-",
  "openbot-instruction:",
] as const;

/** Whether a text is an app note's: trimmed, it opens and closes with the system-reminder tags. */
export function isAppNoteText(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed.startsWith(SYSTEM_REMINDER_OPEN) &&
    trimmed.endsWith(SYSTEM_REMINDER_CLOSE)
  );
}

/** A note's text as the model reads it: wrapped in the system-reminder tags, once. */
export function appNoteText(text: string): string {
  return isAppNoteText(text)
    ? text
    : `${SYSTEM_REMINDER_OPEN}\n${text}\n${SYSTEM_REMINDER_CLOSE}`;
}

/** The AG-UI `metadata` an app note of this kind carries. */
export function appNoteMetadata(kind: AppNoteKind): Record<string, unknown> {
  return { [APP_NOTE_KEY]: { version: APP_NOTE_VERSION, kind } };
}

/** The text of a message's content: a string, or its parts joined when every part is text. */
function contentText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content) || content.length === 0) return undefined;
  const texts: string[] = [];
  for (const part of content) {
    if (
      !part ||
      typeof part !== "object" ||
      (part as { type?: unknown }).type !== "text" ||
      typeof (part as { text?: unknown }).text !== "string"
    )
      return undefined;
    texts.push((part as { text: string }).text);
  }
  return texts.join("");
}

/**
 * Whether a message is an app note: in the user role, and marked by any one of its metadata, an
 * OpenBot note id, or text wrapped in the system-reminder tags.
 */
export function isAppNote(message: {
  role?: unknown;
  id?: unknown;
  metadata?: unknown;
  content?: unknown;
}): boolean {
  if (message.role !== "user") return false;
  // The person's words and a turn's ask are never notes, whatever their text.
  if (
    typeof message.id === "string" &&
    NEVER_NOTE_ID_PREFIXES.some((prefix) =>
      (message.id as string).startsWith(prefix),
    )
  )
    return false;
  const metadata = message.metadata;
  if (
    metadata &&
    typeof metadata === "object" &&
    (metadata as Record<string, unknown>)[APP_NOTE_KEY] !== null &&
    typeof (metadata as Record<string, unknown>)[APP_NOTE_KEY] === "object"
  )
    return true;
  const id = message.id;
  if (
    typeof id === "string" &&
    APP_NOTE_ID_PREFIXES.some((prefix) => id.startsWith(prefix))
  )
    return true;
  const text = contentText(message.content);
  return text !== undefined && isAppNoteText(text);
}

/** The end of the id a message carrying a tool's pictures takes, after the result's own id. */
const PICTURE_MESSAGE_SUFFIX = "-images";

/** The first words of a message's content: its text, or its first part's when that is text. */
function firstText(content: unknown): string {
  const first = Array.isArray(content) ? content[0] : undefined;
  const text =
    typeof content === "string"
      ? content
      : (first as { text?: unknown } | undefined)?.text;
  return typeof text === "string" ? text : "";
}

/**
 * Whether a message in the person's role is one OpenBot made for the model, which no screen draws: by
 * the mark OpenBot gave it (its metadata, its id, or a picture message's id with its words in the
 * tags), never by its words alone. Somebody who types `<system-reminder>` wrote it, and sees it.
 *
 * Narrower than {@link isAppNote}, which reads the words too: that one decides where a Bot's turn
 * began, this one what a person's own conversation hides from them.
 */
export function isMadeForTheModel(message: {
  role?: unknown;
  id?: unknown;
  metadata?: unknown;
  content?: unknown;
}): boolean {
  const { role, id, metadata } = message;
  if (role !== "user") return false;
  if (isAppNote({ role, id, metadata })) return true;
  return (
    typeof id === "string" &&
    id.endsWith(PICTURE_MESSAGE_SUFFIX) &&
    firstText(message.content).trimStart().startsWith(SYSTEM_REMINDER_OPEN)
  );
}

/** Whether a message is the person's own: in the user role, and not an app note. */
export function isPersonMessage(message: {
  role?: unknown;
  id?: unknown;
  metadata?: unknown;
  content?: unknown;
}): boolean {
  return message.role === "user" && !isAppNote(message);
}

/** An app note as an AG-UI user message: its id, its text wrapped, and its metadata. */
export function appNote(input: {
  id: string;
  kind: AppNoteKind;
  text: string;
}): {
  id: string;
  role: "user";
  content: string;
  metadata: Record<string, unknown>;
} {
  return {
    id: input.id,
    role: "user",
    content: appNoteText(input.text),
    metadata: appNoteMetadata(input.kind),
  };
}
