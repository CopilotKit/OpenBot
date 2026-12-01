/** The tool a Bot calls to read the next part of an app's answer that was too long to show at once. */
export const READ_RESULT_PART = "read_result_part";

/**
 * How OpenBot's note after one part of a long answer begins. The server writes it after each part
 * it shows a Bot: how long the whole answer is, which part this is, and the exact call that reads
 * the next one (`partNote`, server/src/plugins/result-parts.ts in the backend).
 */
export const PART_NOTE_OPENING = "[OpenBot: this answer is ";

/**
 * A long answer's part as a person reads it: the app's own text, without OpenBot's note to the Bot.
 *
 * FOUND ON OPENBOT CLOUD'S FIREFLIES TASK, RUN END TO END. The note is written for the model ("To
 * read part 2, call read_result_part with {…}. Read every part you need before you answer…"), and
 * it is stored with the part, so a step opened in the conversation showed it to the person, the
 * tool's name and its arguments in JSON included. The note is read here once: which part this is,
 * of how many, and the text before it.
 */
export function withoutPartNote(text: string): {
  text: string;
  part?: number;
  parts?: number;
} {
  const at = text.lastIndexOf(PART_NOTE_OPENING);
  if (at < 0) return { text };
  const note = text.slice(at).trimEnd();
  const where =
    /^\[OpenBot: this answer is [\d,]+ characters long\b[\s\S]*?This is part (\d+) of (\d+):/.exec(
      note,
    );
  if (!where || !note.endsWith("]")) return { text };
  return {
    text: text.slice(0, at).trimEnd(),
    part: Number(where[1]),
    parts: Number(where[2]),
  };
}
