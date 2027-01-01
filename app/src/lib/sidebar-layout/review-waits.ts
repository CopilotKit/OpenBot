import type { TaskListEntry } from "@/lib/api/generated/model";
import { ATTENTION_ORDER, type Attention } from "./subthread-sections";

/*
 * WHAT A SUBTHREAD WAITS ON THE PERSON FOR, for its row and For review. Pure rules, no React.
 *
 * Read from the person's Tasks list, the one Inbox reads (listTaskListEntries), so a row, Inbox and
 * the rail's count never disagree, and dismissing in one place clears it in the other. Only what is
 * asked in the conversation itself marks it: an approval, a question, a card a run is stopped on, a
 * task wanting input or review, a hand-off wanting the person. A Bot's find (an `item`) is not: it
 * is worked on from Inbox, as the old design's waiting line left it out too.
 */

/** What each kind of wait is called, as the design's row says it (its `attention` table). */
export const ATTENTION_WORDS: Record<Attention, string> = {
  approval: "Needs approval",
  input: "Needs a reply",
  error: "Error",
  offline: "Offline",
  paused: "Paused",
};

/**
 * What an entry waits on, by what it asks: a run paused at its limit is paused, an approval (or an
 * approval card) needs approval, a task stopped on an app whose account is signed out is offline
 * (`reconnect`, which the server sets from the account's state, never from words), work that
 * couldn't finish is an error, and anything else asked of the person (a question, input, a review)
 * needs a reply.
 */
export function attentionOf(
  entry: Pick<TaskListEntry, "kind" | "ask" | "pausedRun" | "reconnect">,
): Attention {
  if (entry.pausedRun) return "paused";
  if (entry.kind === "approval" || entry.ask === "approval") return "approval";
  if (entry.reconnect) return "offline";
  if (entry.ask === "retry") return "error";
  return "input";
}

/** One conversation's wait. */
export type RowWait = {
  attention: Attention;
  /** The most pressing entry, whose words the row says. */
  lead: TaskListEntry;
  /** Every entry for review in the conversation, not saved for Later: what Dismiss takes off. */
  entries: TaskListEntry[];
  /** Everything the conversation waits on was saved for Later. */
  later: boolean;
};

/**
 * Each conversation's wait, from the Tasks list's entries that need the person. `laterIds` are the
 * entries saved for Later (Inbox's own reading of them). The list's own order is kept inside a kind,
 * so the lead is the most pressing kind, then the server's rank.
 */
export function waitsByConversation(
  entries: readonly TaskListEntry[],
  laterIds: ReadonlySet<string> = new Set(),
): Map<string, RowWait> {
  const byConversation = new Map<string, TaskListEntry[]>();
  for (const entry of entries) {
    if (entry.state !== "needs_you" || entry.kind === "item") continue;
    const id = entry.conversationId;
    if (!id) continue;
    const listed = byConversation.get(id) ?? [];
    if (!listed.some((one) => one.id === entry.id)) listed.push(entry);
    byConversation.set(id, listed);
  }
  const waits = new Map<string, RowWait>();
  const later = (entry: TaskListEntry) =>
    Boolean(entry.later) || laterIds.has(entry.id);
  const rank = (entry: TaskListEntry) =>
    ATTENTION_ORDER.indexOf(attentionOf(entry));
  for (const [id, listed] of byConversation) {
    const open = listed.filter((entry) => !later(entry));
    const shown = open.length ? open : listed;
    const lead = [...shown].sort((a, b) => rank(a) - rank(b))[0];
    if (!lead) continue;
    waits.set(id, {
      attention: attentionOf(lead),
      lead,
      entries: open,
      later: open.length === 0,
    });
  }
  return waits;
}

/**
 * Each conversation's entries the person dismissed from review and that are still dismissed
 * (listTaskListHistory, view dismissed): what Restore to review brings back.
 */
export function dismissedByConversation(
  entries: readonly TaskListEntry[],
): Map<string, TaskListEntry[]> {
  const byConversation = new Map<string, TaskListEntry[]>();
  for (const entry of entries) {
    if (entry.state !== "dismissed" || entry.kind === "item") continue;
    const id = entry.conversationId;
    if (!id) continue;
    const listed = byConversation.get(id) ?? [];
    if (!listed.some((one) => one.id === entry.id)) listed.push(entry);
    byConversation.set(id, listed);
  }
  return byConversation;
}
