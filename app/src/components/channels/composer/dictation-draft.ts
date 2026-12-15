import {
  mergeAdjacentTextSegments,
  type Segment,
  segmentsToPlainText,
  text,
} from "prompt-area/helpers";

/** A segment's length in the box's plain text, as prompt-area counts caret offsets. */
function lengthOf(segment: Segment): number {
  return segment.type === "text"
    ? segment.text.length
    : segment.trigger.length + segment.displayText.length;
}

/**
 * Put dictated words in the draft at `at`, a caret offset in its plain text, or at its end when `at`
 * is null, and say where the caret goes: right after the last dictated word. Chips and every other
 * word stay as they are. A space goes between the words and whatever they meet on either side.
 *
 * The leaders do the same: Claude Code inserts the transcript at the caret and leaves the caret at
 * the end of it, so typing and dictating can be mixed in any order
 * (code.claude.com/docs/en/voice-dictation), and Gemini's dictation types at the caret.
 */
export function insertDictation(
  segments: Segment[],
  transcript: string,
  at: number | null,
): { segments: Segment[]; caret: number } {
  const plain = segmentsToPlainText(segments);
  let point =
    at === null ? plain.length : Math.min(Math.max(at, 0), plain.length);
  const words = transcript.trim();
  if (!words) return { segments, caret: point };
  const before: Segment[] = [];
  const after: Segment[] = [];
  let offset = 0;
  for (const segment of segments) {
    const length = lengthOf(segment);
    if (offset + length <= point) before.push(segment);
    else if (offset >= point) after.push(segment);
    else if (segment.type === "text") {
      before.push(text(segment.text.slice(0, point - offset)));
      after.push(text(segment.text.slice(point - offset)));
    } else {
      // A chip is one piece: the words go after it, not inside it.
      before.push(segment);
      point = offset + length;
    }
    offset += length;
  }
  const previous = plain[point - 1];
  const next = plain[point];
  const lead = previous !== undefined && !/\s/.test(previous) ? " " : "";
  const trail = next !== undefined && !/\s/.test(next) ? " " : "";
  return {
    segments: mergeAdjacentTextSegments([
      ...before,
      text(lead + words + trail),
      ...after,
    ]),
    caret: point + lead.length + words.length,
  };
}

/** Where the caret was in the box when the microphone was pressed, and the box's text then. */
export type DictationPoint = { at: number; text: string };

/**
 * `point`'s offset while the box still holds the text it was measured in, else null: the box has
 * changed since, and its end is where the words go.
 */
export function dictationPointIn(
  point: DictationPoint | null,
  segments: Segment[],
): number | null {
  return point && point.text === segmentsToPlainText(segments)
    ? point.at
    : null;
}
