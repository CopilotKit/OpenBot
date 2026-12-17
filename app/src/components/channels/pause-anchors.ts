import type { Message } from "@ag-ui/core";
import type { TranscriptItem } from "@/components/channels/tool-activity";

/**
 * WHERE A BOT'S PAUSE IS DRAWN IN THE TRANSCRIPT: right after the message the conversation had
 * reached when the Bot paused (`BotInterrupt.afterMessageId`, which the server sets), answered or
 * not, so a pause answered last week stays where it was asked, folded with its answer, as an
 * answered tool approval stays at its call.
 *
 * The transcript draws messages as rows, and one row can hold several messages (a run of steps, a
 * turn's work folded into one line), so the pause goes under the last row that holds anything at or
 * before that message. A message the transcript doesn't hold (an older page not read yet) anchors
 * nothing, and the pause is left to the end of the conversation (`BotPauses`) only while it waits.
 */

/** A pause (the approval's id) and the message it followed. */
export type AnchoredPause = { id: string; afterMessageId: string };

/** Every pause, by the key of the row it is drawn under. */
export function pauseRowsOf(
  messages: readonly Message[],
  items: readonly TranscriptItem[],
  /** The key of the row that draws an item: its own, or the line or list it is drawn in. */
  rowOf: (item: TranscriptItem) => string,
  pauses: readonly AnchoredPause[],
): Map<string, string[]> {
  const rows = new Map<string, string[]>();
  if (pauses.length === 0) return rows;
  // Where each message sits, and where each call's result does, by the call.
  const at = new Map<string, number>();
  const resultAt = new Map<string, number>();
  messages.forEach((message, index) => {
    at.set(message.id, index);
    if (message.role === "tool") resultAt.set(message.toolCallId, index);
  });
  // How far into the conversation each row reaches: the last message it holds.
  const reach = items.map((item) => reachOf(item, at, resultAt));
  for (let index = 1; index < reach.length; index++)
    if (reach[index] === -1) reach[index] = reach[index - 1] ?? -1;
  for (const pause of pauses) {
    const anchor = at.get(pause.afterMessageId);
    if (anchor === undefined) continue;
    let last = -1;
    reach.forEach((reached, index) => {
      if (reached !== -1 && reached <= anchor) last = index;
    });
    const item = items[last];
    if (!item) continue;
    const key = rowOf(item);
    rows.set(key, [...(rows.get(key) ?? []), pause.id]);
  }
  return rows;
}

/** The ids of the messages the transcript holds, for the end of the conversation to leave alone. */
export function anchoredIn(
  messages: readonly Message[],
): (afterMessageId: string | undefined) => boolean {
  const ids = new Set(messages.map((message) => message.id));
  return (afterMessageId) =>
    afterMessageId !== undefined && ids.has(afterMessageId);
}

/** The last message a row holds, by its place in the conversation; -1 where it names none. */
function reachOf(
  item: TranscriptItem,
  at: Map<string, number>,
  resultAt: Map<string, number>,
): number {
  if (item.kind === "tool")
    return Math.max(
      at.get(item.messageId ?? "") ?? -1,
      resultAt.get(item.toolCall.id) ?? -1,
    );
  if (item.kind === "tools")
    return Math.max(
      -1,
      ...item.steps.map((step) => reachOf(step, at, resultAt)),
    );
  // A message's files ride under its id, `<message>:files` or `<message>:attachments`.
  const own = at.get(item.id);
  if (own !== undefined) return own;
  const colon = item.id.lastIndexOf(":");
  return colon === -1 ? -1 : (at.get(item.id.slice(0, colon)) ?? -1);
}
