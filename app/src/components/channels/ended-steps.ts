import { CUT_OFF_ANSWER } from "@/lib/plugins/tool-result";
import type { VisibleChatItem } from "./chat-messages";
import { isPersons } from "./transcript-turns";

/** What a step whose turn ended before its answer came back is given to be drawn by: cut off. */
const ENDED_UNANSWERED = `${CUT_OFF_ANSWER}.`;

/**
 * A TURN THAT HAS ENDED LEAVES NOTHING IN IT UNDER WAY. The one rule every row of a conversation is
 * drawn by, live and after a reload: a step with no answer is under way only while its turn is. Once
 * the turn is over, whatever ended it (a failure, the person's Stop, the connection found ended, a
 * time limit, OpenBot holding off), the step was cut off, and is drawn as one: "interrupted", or
 * "stopped" where the person's Stop ended it, or "held" where their take over did (`CutOffWordContext`),
 * the same purpose-built line a step the server found cut off has always had (`cutOffStep`).
 *
 * SEEN IN REAL USE, on OpenBot's own Bot in Chromium and WebKit: it looked for a tool, its provider
 * refused the next call, and under the turn's correct notice its finished step still read "Thinking",
 * live and after a reload. A step it was in the middle of read "Looking for a tool…", shimmering. Each
 * kind of row decided "under way" for itself from whether its call had an answer, and a turn that
 * ended without one was read as a turn still going. As Claude Code marks a call cut short
 * "Interrupted" and ChatGPT's thinking line reads "Stopped thinking" once stopped, nothing moves once
 * the turn is over.
 *
 * Which steps are settled: those of the latest turn, once it has ended (`ended`: the conversation says
 * how it ended) and no run of it is going nor carried on by the server (`live`). Never a step that
 * waits on the person (`keepOpen`: an approval waiting, the Bot's computer asking them to take over, a
 * step the server carries on): it is not over, it waits, and its own card says so. A turn that paused
 * to ask the person, with no ending said, is waiting too, and is left as it is.
 *
 * Drawn only: what the Bot is told is its thread, never these items. The same items come back when
 * nothing changed, so memoised rows aren't drawn again.
 */
export function settleEndedSteps(
  items: VisibleChatItem[],
  {
    live,
    ended,
    keepOpen,
  }: {
    /**
     * A run of the conversation is going, or the server carries it on. Nothing is settled then: a
     * message sent while the Bot works lands after the step it is still taking.
     */
    live: boolean;
    ended: boolean;
    keepOpen: ReadonlySet<string> | readonly string[];
  },
): VisibleChatItem[] {
  if (live || !ended) return items;
  const open = keepOpen instanceof Set ? keepOpen : new Set(keepOpen);
  // The latest turn: just after the person last sent something.
  const from = items.findLastIndex((item) => isPersons(item)) + 1;
  let settled: VisibleChatItem[] | null = null;
  items.forEach((item, index) => {
    if (item.kind !== "tool" || item.result !== undefined) return;
    if (index < from || open.has(item.toolCall.id)) return;
    settled ??= [...items];
    settled[index] = { ...item, result: ENDED_UNANSWERED };
  });
  return settled ?? items;
}
