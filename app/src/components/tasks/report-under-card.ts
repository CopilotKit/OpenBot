import {
  DELEGATE_TOOL,
  FOLLOW_UP_TOOL,
  latestSteers,
  readDelegateResult,
  readTaskActionResult,
  readTaskReport,
  STOP_TOOL,
} from "@openbot/shared/orchestration";
import type { TranscriptItem } from "@/components/channels/tool-activity";
import { asText } from "@/lib/plugins/tool-result";

/** The task whose card a row draws, or null for a row that draws no task's card. */
function cardOf(item: TranscriptItem): string | null {
  if (item.kind !== "tool" || item.result === undefined) return null;
  const name = item.toolCall.function.name;
  const answer = asText(item.result);
  if (name === DELEGATE_TOOL) return readDelegateResult(answer)?.taskId ?? null;
  // `follow_up` and `stop` draw the card of the task they reached, as it stands now.
  if (name === FOLLOW_UP_TOOL || name === STOP_TOOL)
    return readTaskActionResult(answer)?.taskId ?? null;
  return null;
}

/**
 * The rows where a task's app cards are drawn with its result: each task's newest result, one per
 * task. The cards are read from the task's whole thread, so drawn under each of its results a task
 * that carried on showed its first answer's calendar twice (`TaskAppCards`).
 */
export function resultsWithAppCards(
  items: readonly TranscriptItem[],
): ReadonlySet<string> {
  const newest = new Map<string, string>();
  for (const item of items) {
    if (item.kind !== "text") continue;
    const report = readTaskReport(item.id);
    if (report?.kind === "result") newest.set(report.taskId, item.id);
  }
  return new Set(newest.values());
}

/** The rows where "You told it" is drawn (`latestSteers`, shared/orchestration.ts). */
export function steerLines(items: readonly TranscriptItem[]): Set<string> {
  return latestSteers(
    items.flatMap((item) => (item.kind === "text" ? [item.id] : [])),
  );
}

/**
 * The reports drawn directly under their own task's card: nothing between them but what that task
 * itself said (its needs-you line, the line saying what the person told it, an earlier result).
 *
 * THE CARD IS THE TASK. A report leads into its task's thread (a result with a chip naming its
 * task, a needs-you or couldn't-finish line with its Open thread), so one that lands away from its
 * card (after the person asked something else, or under another task's card) still says which task
 * it is about and leads there. Directly under its own card that said the card's title and its Open
 * thread a second time, and the task read as shown twice: a result first, and then a task OpenBot
 * stopped, whose line under the card carried a second Open thread (found in the product,
 * 2026-12-09). Every report there is drawn without it.
 */
export function reportsUnderTheirCards(
  items: readonly TranscriptItem[],
): ReadonlySet<string> {
  const under = new Set<string>();
  items.forEach((item, index) => {
    if (item.kind !== "text") return;
    const report = readTaskReport(item.id);
    // A steer is its own line, where it happened (`steerLines`), never a report under the card.
    if (!report || report.kind === "steer") return;
    for (let at = index - 1; at >= 0; at -= 1) {
      const before = items[at] as TranscriptItem;
      const card = cardOf(before);
      if (card !== null) {
        if (card === report.taskId) under.add(item.id);
        return;
      }
      // What this same task said since its card sits in the card's column too.
      if (
        before.kind === "text" &&
        readTaskReport(before.id)?.taskId === report.taskId
      )
        continue;
      return;
    }
  });
  return under;
}
