import type { TranscriptItem } from "./tool-activity";

/**
 * WHERE A CONVERSATION OPENS.
 *
 * Every conversation used to open at its end. With a Bot's new answer taller than the view, that put
 * the person at the bottom of something they had not read: the Chief of Staff's morning brief opened
 * on the last rows of its "Needs you" card, with the brief's opening lines above the fold, and the
 * person had to scroll up to find where it began.
 *
 * So a conversation with something new from a Bot opens where the new part starts, and one with
 * nothing new opens at its newest message, as before. That is what the messaging apps do with unread
 * messages: Microsoft Teams opens a chat on the last message read, with a button to jump to the
 * newest (Microsoft 365 message center MC1084638, 2025), and Slack offers "Start where you left off"
 * and jumps to the first unread on Cmd/Ctrl+J. The assistants (ChatGPT, Claude, Gemini) document no
 * landing point and have no unread state, since nothing is said there unasked; reopening at the newest
 * message is the case with nothing new here. The scroll-to-end button stays, as Teams' jump button
 * does.
 *
 * Only when landing at the end would cut the new part's start off: a short new answer is already all
 * in view at the end, with what came before it above, and is left there.
 */

/**
 * Where the Bot's newest answer starts: the first row after the last thing from the other side (the
 * person's message or files, a routine firing, a Chief of Staff's first look, an answer to a
 * question). Null when nothing from a Bot comes after it, or nothing is there at all.
 *
 * A conversation with one Bot carries no time on its rows, only the conversation's last-read time, so
 * this is the best place the app can tell for "the first unread message": everything the Bot said in
 * its newest answer. Several answers unread at once (a Bot that spoke twice while the person was
 * away) open on the newest of them, with the one before it just above.
 */
export function newestAnswerStart(
  items: readonly TranscriptItem[],
): string | null {
  const after =
    items.findLastIndex(
      (item) =>
        item.kind === "attachments" ||
        (item.kind === "text" && item.role === "user"),
    ) + 1;
  return items[after]?.id ?? null;
}

/** One line of a conversation that keeps a time on each line: a group conversation. */
export type TimedLine = {
  id: string;
  /** The Bot that said it, or null for a person's message. */
  agentId: string | null;
  /** When it was said, as ISO 8601; "" where the time was not kept. */
  createdAt: string;
};

/**
 * The first line a Bot said after the person last read the conversation, as Slack and Teams open on.
 * Null when there is none: the conversation opens at its newest message. A conversation never read
 * opens on the first thing a Bot said in it.
 */
export function firstUnreadLine(
  lines: readonly TimedLine[],
  readAt: string | null,
): string | null {
  const read = readAt === null ? Number.NEGATIVE_INFINITY : Date.parse(readAt);
  for (const line of lines) {
    if (line.agentId === null || line.createdAt === "") continue;
    if (Date.parse(line.createdAt) > read) return line.id;
  }
  return null;
}

/**
 * Whether the conversation from a row's start to its end is taller than the view: at the end, the
 * row's start would be above the top of the view, and the person would land in the middle of it.
 */
export function startCutOffAtEnd(row: Element, viewport: Element): boolean {
  const start =
    row.getBoundingClientRect().top -
    viewport.getBoundingClientRect().top +
    viewport.scrollTop;
  return viewport.scrollHeight - start > viewport.clientHeight + 0.5;
}

/** How far a held row may drift before the view is moved back: more than an entrance's offset. */
const SETTLED_PX = 8;

/** The row a conversation's view holds by its `data-message-id`, or null when it is not drawn. */
export function rowIn(viewport: Element, id: string): HTMLElement | null {
  return viewport.querySelector<HTMLElement>(
    `[data-message-id="${CSS.escape(id)}"]`,
  );
}

/** What a person does that makes the view theirs: scrolling, pressing, typing, touching. */
const INPUTS = ["wheel", "keydown", "touchstart", "pointerdown"] as const;

/** Calls `moved` the first time the person does anything (`INPUTS`). Returns the release. */
export function untilThePersonMoves(moved: () => void): () => void {
  const once = () => {
    release();
    moved();
  };
  function release() {
    for (const input of INPUTS) window.removeEventListener(input, once, true);
  }
  for (const input of INPUTS)
    window.addEventListener(input, once, { capture: true, passive: true });
  return release;
}

/**
 * OPENS THE VIEW ON A ROW WHEN THE END WOULD CUT ITS START OFF, AND KEEPS IT THERE UNTIL THE PERSON
 * MOVES. `land` moves the view to the row (the scroller's own move, so it stops following the end)
 * and says whether it did.
 *
 * WATCHED, NOT DECIDED ONCE. An answer's pictures, charts and cards are drawn a beat after its words,
 * so it can fit the view when it is first laid out and run past it a moment later: then it is landed
 * on. And once landed, the rows above it can still change height (an entrance, a card drawn late),
 * and the view can lose height to a card coming in over the composer: the view is moved back by
 * however far the row moved. Nothing is moved by the answer still being written below it, which adds
 * below and leaves the row where it is. All of it stops the moment the person scrolls, presses, types
 * or touches anything.
 *
 * FOUND BY ITS ID EACH TIME, NOT HELD. A row can be drawn again while its answer is written (moved
 * from the conversation's history into what arrived live), and the element first found is then no
 * longer on the page: watching it, nothing was ever landed on.
 *
 * Returns the release, for when the conversation goes or opens on another row.
 */
export function openOnRow(
  id: string,
  viewport: HTMLElement,
  land: () => boolean,
): () => void {
  let at: number | null = null;
  let frame = 0;
  const offsetOf = (row: HTMLElement) =>
    row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
  const check = () => {
    const row = rowIn(viewport, id);
    if (row === null) return;
    if (at === null) {
      if (startCutOffAtEnd(row, viewport) && land()) {
        // Where the landing put it: read after the move, not before.
        at = offsetOf(row);
        frame = requestAnimationFrame(everyFrame);
      }
      return;
    }
    const moved = offsetOf(row) - at;
    // Past a row's entrance, which draws it a few pixels low for its first moments.
    if (Math.abs(moved) > SETTLED_PX) viewport.scrollTop += moved;
  };
  /*
   * AND ONCE A FRAME WHILE IT IS HELD. Something above the row can get shorter in the same frame as
   * the answer below it gets longer (an earlier reply's actions folding away as the new one starts),
   * and the column's height doesn't change: nothing is resized, and the row had gone up by that
   * much with nothing to say so. One read of where the row is, a frame, until the person moves.
   */
  function everyFrame() {
    check();
    frame = requestAnimationFrame(everyFrame);
  }
  check();
  // The rows' column: the rows above and in the answer change its height when they change theirs.
  const content =
    viewport.querySelector("[data-slot=message-scroller-content]") ??
    rowIn(viewport, id)?.parentElement;
  const observer =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
  observer?.observe(viewport);
  if (content) observer?.observe(content);
  const stop = () => {
    observer?.disconnect();
    cancelAnimationFrame(frame);
  };
  const stopWatching = untilThePersonMoves(stop);
  return () => {
    stop();
    stopWatching();
  };
}
