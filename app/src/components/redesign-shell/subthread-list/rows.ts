import {
  conversationState,
  waitsOnPerson,
} from "@openbot/shared/conversation-state";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { subthreadTitle } from "@/lib/channels/label";
import { leadBotOf } from "@/lib/channels/lead";
import type { ChannelSummary } from "@/lib/channels/queries";
import { finishAttributes } from "@/lib/finish";
import type { RowWait } from "@/lib/sidebar-layout/review-waits";
import type { SubthreadRow } from "@/lib/sidebar-layout/subthread-sections";

/** A subthread as the list draws it: the rules' row, with the conversation it came from. */
export type ListRow = SubthreadRow & {
  channel: ChannelSummary;
  /** What the row says: the conversation's title, or "New subthread" for one nobody has named. */
  title: string;
  /** The Bot it belongs to (its lead, `leadBotOf`), for its colours and, at Home, its name. */
  botId: string | undefined;
  /** What it waits on the person for, from their Tasks list (`withWaits`). */
  wait?: RowWait;
  /** What of it the person dismissed from review and is still dismissed: Restore to review. */
  dismissedEntries?: TaskListEntry[];
};

/**
 * The rows with what each waits on the person for (`waitsByConversation`) and what of each they
 * dismissed (`dismissedByConversation`): For review's kind, Later, and Dismissed. A row with a new
 * ask is in For review again whatever was dismissed before it.
 */
export function withWaits(
  rows: readonly ListRow[],
  waits: ReadonlyMap<string, RowWait>,
  dismissed: ReadonlyMap<string, TaskListEntry[]>,
): ListRow[] {
  if (waits.size === 0 && dismissed.size === 0) return [...rows];
  return rows.map((row) => {
    const wait = waits.get(row.id);
    const gone = dismissed.get(row.id);
    if (!wait && !gone) return row;
    return {
      ...row,
      ...(wait ? { wait, attention: wait.attention, later: wait.later } : {}),
      ...(gone ? { dismissedEntries: gone } : {}),
      // Dismissed only while nothing new waits: a new ask puts it back in For review.
      dismissed: !wait && Boolean(gone?.length),
    };
  });
}

/**
 * A conversation as a row of the list. What it waits on is the server's word on the row itself
 * (`state`: an approval, or a question or a paused run), and, where the Tasks list says more of it,
 * that (`withWaits`).
 *
 * FOUND ON STAGING (1.5, 244): a subthread a Bot asked a question in listed as an ordinary row, with
 * no For review section, because only the Tasks list marked a row, and it named that wait under
 * another conversation. The row's own state is read with the list, so it is never missed.
 */
export function listRow(channel: ChannelSummary): ListRow {
  const at = Date.parse(channel.lastMessageAt ?? channel.createdAt);
  const waiting = conversationState(channel.state);
  return {
    ...(waitsOnPerson(waiting)
      ? { attention: waiting === "approval" ? "approval" : "input" }
      : {}),
    id: channel.id,
    updatedAt: Number.isNaN(at) ? 0 : at,
    pinned: channel.pinned,
    pinRank: channel.pinRank ?? null,
    archived: Boolean(channel.archivedAt),
    driver: channel.driver,
    shared: channel.shared === true,
    channel,
    title: subthreadTitle(channel),
    botId: leadBotOf(channel.agentIds),
  };
}

/**
 * What puts a row in its Bot's finish (the selected fill, its marker, the unread dot): the Bot's
 * saved finish once Bots carry one, its seed's until then. Nothing for a row with no Bot known.
 */
export function rowFinish(
  seed: string | null | undefined,
  saved: string | null | undefined,
): { "data-finish"?: string } {
  return seed ? finishAttributes(seed, saved) : {};
}

/**
 * A Bot's ranked subthreads with the shared conversations it takes part in added, each once.
 *
 * STOPGAP until the server can list shared conversations in the ranked list itself: that list
 * leaves them out, so they come from the Bot's plain list (`botId` alone), where each is marked
 * `shared`. While the ranked list has more pages, a shared row older than the oldest unpinned
 * ranked row waits for them, so the newest-first order never shifts under the person; a pinned one
 * shows at once (pins keep their own order).
 */
export function withSharedRows(
  ranked: readonly ListRow[],
  botList: readonly ChannelSummary[] | undefined,
  rankedHasMore: boolean,
): ListRow[] {
  if (!botList) return [...ranked];
  const have = new Set(ranked.map((row) => row.id));
  const frontier = rankedHasMore
    ? oldestUnpinned(ranked)
    : Number.NEGATIVE_INFINITY;
  const shared = botList
    .filter((channel) => channel.shared === true && !have.has(channel.id))
    .map(listRow)
    .filter((row) => row.pinned || row.updatedAt >= frontier);
  return [...ranked, ...shared];
}

/** The latest activity of the oldest unpinned row, or -Infinity with none. */
export function oldestUnpinned(rows: readonly ListRow[]): number {
  let oldest = Number.POSITIVE_INFINITY;
  for (const row of rows)
    if (!row.pinned && row.updatedAt < oldest) oldest = row.updatedAt;
  return oldest === Number.POSITIVE_INFINITY
    ? Number.NEGATIVE_INFINITY
    : oldest;
}

/** The order the list is in, as one string, for effects that wait for a new order. */
export const orderOf = (rows: readonly { id: string }[]) =>
  rows.map((row) => row.id).join(" ");
