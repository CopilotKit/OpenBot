/**
 * "All subthread options" in a row's menu opens the subthread with its Subthread options open there,
 * as the design's `rowMore` does (enter the subthread, then `conversationMenu`). The row asks before
 * it opens the subthread; the subthread's options take the ask once, as they mount.
 */

let asked: string | null = null;

/** Ask for a conversation's options to open once it is on screen. */
export function askForOptions(conversationId: string): void {
  asked = conversationId;
}

/** Whether its options were asked for; the ask is used up either way for that conversation. */
export function takeOptionsAsk(conversationId: string): boolean {
  if (asked !== conversationId) return false;
  asked = null;
  return true;
}
