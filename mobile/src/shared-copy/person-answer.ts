/**
 * Written by scripts/generate-mobile-shared.ts from shared/person-answer.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * A person's answer to a question a Bot asked them (`ask_person`), as the person reads it.
 *
 * The server stores an answer as the message the Bot's model reads (the backend's
 * `questionResponseMessage`), under the id `person-response:<question id>`:
 *
 *   In response to your question: <the question>
 *
 *   <the person's words>
 *
 * The opening is for the model, as a system reminder is in Claude Code: the person sees only their own
 * words. The phone drew the opening on every answer, and the web app left part of a question of more
 * than one paragraph.
 *
 * A FILE GIVEN IN ANSWER. Where a Bot can ask for a file (OpenBot 1.5), the answer also carries the
 * file as an attachment part and a line naming it after the person's words:
 * `[The person gave you a file: "<name>" (<type>). It is attached to this message.]`. That line is
 * the model's too, and is read here so the person sees the file's row instead. A server that never
 * writes it loses nothing.
 *
 * Declared at both ends, as a status code is: the server writes the framing and this reads it. Read by
 * the web app (`shownAnswer`) and OpenBot Mobile (`shownMessages`), through its copy
 * (`scripts/generate-mobile-shared.ts`). It imports nothing.
 */

/** The id an answer is stored under: `person-response:<question id>`. */
export const ANSWER_PREFIX = "person-response:";

/** What the answer's message starts with, before the question it answers. */
export const ANSWER_LEAD = "In response to your question: ";

/** What the line naming a file the person gave starts with. It is the message's last line. */
export const FILE_NOTE_OPENING = "[The person gave you a file: ";

/** The line naming the file: its name as a JSON string, then its type. Last, alone or after a blank line. */
const FILE_NOTE =
  /(?:^|\n\n)\[The person gave you a file: ("(?:[^"\\\n]|\\.)*") \(([^)\n]*)\)\. It is attached to this message\.\]$/;

/** A file the person gave with their answer, as the line naming it says. */
export type AnsweredFile = { name: string; mimeType: string };

/** What the person said in an answer: their words (empty for a file alone) and the file they gave. */
export type PersonsAnswer = { words: string; file: AnsweredFile | null };

function nameOf(quoted: string): string {
  try {
    const name: unknown = JSON.parse(quoted);
    return typeof name === "string" ? name : quoted;
  } catch {
    return quoted;
  }
}

/**
 * Which of the questions asked is the one this answer's text answers: the one it opens with, the
 * longest where one question starts another. Not simply the latest asked: a Bot can ask two in one
 * turn, and a person can answer an older one after a newer. Undefined when none is.
 */
export function answeredQuestion(
  text: string,
  questions: Iterable<string>,
): string | undefined {
  let found: string | undefined;
  for (const question of questions)
    if (
      text.startsWith(`${ANSWER_LEAD}${question}\n\n`) &&
      (found === undefined || question.length > found.length)
    )
      found = question;
  return found;
}

/**
 * The person's side of an answer's text, or null for a message that is not an answer. `question`, when
 * the reader knows it (the Bot's `ask_person` call on the web, the message's `question` on the phone),
 * cuts the opening exactly, however many paragraphs the question runs to; without it the opening ends
 * at the first blank line.
 */
export function personsAnswer(
  id: string,
  text: string,
  question?: string,
): PersonsAnswer | null {
  if (!id.startsWith(ANSWER_PREFIX) || !text.startsWith(ANSWER_LEAD))
    return null;
  const opening =
    question !== undefined ? `${ANSWER_LEAD}${question}\n\n` : undefined;
  let start: number;
  if (opening && text.startsWith(opening)) start = opening.length;
  else {
    const split = text.indexOf("\n\n");
    if (split === -1) return null;
    start = split + 2;
  }
  const said = text.slice(start);
  const note = FILE_NOTE.exec(said);
  if (!note) return { words: said, file: null };
  return {
    words: said.slice(0, note.index),
    file: { name: nameOf(note[1] ?? ""), mimeType: note[2] ?? "" },
  };
}
