/**
 * WHAT A MODEL CALL WAS FOR, IN WORDS: the one place the words a usage record stores for a
 * compaction's own calls, and the label a Bot's run trace shows for them, are kept, so the two
 * always match. The server writes the words (model-gateway/call-purpose.ts); the trace shows the
 * labels.
 *
 * WHY. On staging (build 347, a real-model proof run) a summary prepared ahead, in the background,
 * before the conversation reached its limit, was recorded as "compaction", the same word as a
 * compaction asked at the limit. Read beside the run it was made in, it looked like compaction had
 * run late. Whether a conversation was compacted is told by its compaction record, not by this
 * call: a prepared summary is used only where the conversation later reaches its limit. Claude
 * Code tells the two apart the same way: a compaction says whether its summary was prepared ahead
 * ("precomputed", `precompute_reuse`, code.claude.com/docs/en/monitoring-usage, Compaction event).
 */

/** A compaction's own call, asked when the conversation reached its limit. */
export const COMPACTION_PURPOSE = "compaction";

/** A summary prepared ahead, in the background, before the conversation reached its limit. */
export const PREPARED_SUMMARY_PURPOSE = "prepared_summary";

const LABELS: Readonly<Record<string, string>> = {
  [COMPACTION_PURPOSE]: "Compaction",
  [PREPARED_SUMMARY_PURPOSE]: "Summary prepared ahead",
};

/** The label a model call's purpose shows, where it has its own; none for the rest. */
export function callPurposeLabel(
  purpose: string | null | undefined,
): string | undefined {
  return purpose ? LABELS[purpose] : undefined;
}
