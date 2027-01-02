/**
 * A ROW THAT DRAWS NOTHING TAKES NO ROOM, WHATEVER IT IS, AS ON THE WEB APP.
 *
 * A conversation's list spaces its rows with one gap (`TRANSCRIPT_GAP`), and a gap sits between every
 * two cells, an empty one too: a line whose Bot's call drew nothing (a finished job's row, gone), an
 * event this app doesn't draw, or a note with no words left a blank of two gaps where one belongs. So
 * the cell measures itself (`TranscriptCell`): one with no height gives back the one gap it would add,
 * and the lines around it sit as they would without it. The size decides, never the line's kind, so a
 * new line that can draw nothing is covered the day it is written.
 */

/** The space between two lines of a conversation: the design's 20. */
export const TRANSCRIPT_GAP = 20;

/**
 * The start margin a cell of a conversation's list takes, from its drawn height: the gap given back
 * when it drew nothing, none otherwise. A height not measured yet is not nothing.
 */
export function emptyRowMargin(
  height: number | undefined,
  gap: number = TRANSCRIPT_GAP,
): number {
  return height === 0 && gap > 0 ? -gap : 0;
}
