import { conversationTitle } from "@/lib/channels/label";
import type { ChannelSummary } from "@/lib/channels/queries";
import { finishAttributes } from "@/lib/finish";
import type { SubthreadRow } from "@/lib/sidebar-layout/subthread-sections";

/** A subthread as the list draws it: the rules' row, with the conversation it came from. */
export type ListRow = SubthreadRow & {
  channel: ChannelSummary;
  /** What the row says: the conversation's title, or "New subthread" for one nobody has named. */
  title: string;
  /** The Bot it belongs to (its first), for its colours and, at Home, its name. */
  botId: string | undefined;
};

/** A conversation as a row of the list. For review is empty until the server says what waits. */
export function listRow(channel: ChannelSummary): ListRow {
  const at = Date.parse(channel.lastMessageAt ?? channel.createdAt);
  return {
    id: channel.id,
    updatedAt: Number.isNaN(at) ? 0 : at,
    pinned: channel.pinned,
    pinRank: channel.pinRank ?? null,
    archived: Boolean(channel.archivedAt),
    driver: channel.driver,
    shared: channel.shared === true,
    channel,
    title: conversationTitle(channel) || "New subthread",
    botId: channel.agentIds[0],
  };
}

/**
 * What puts a row in its Bot's finish (the selected fill, its marker, the unread dot): the Bot's
 * saved finish once Bots carry one, its seed's until then. Nothing for a row with no Bot known.
 */
export function rowFinish(
  seed: string | undefined,
  saved?: string | null,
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

/**
 * How many times the person was mentioned in the conversation since they last read it: where a
 * mention's count badge plugs in. The server's per-reader `unreadMentions` is still to come; until
 * it is there this is 0, and a colleague's message only makes the row bold (`unseen` in
 * shared/unread.ts), never a count.
 */
export function mentionCount(channel: ChannelSummary): number {
  const mentions = (channel as { unreadMentions?: unknown }).unreadMentions;
  return typeof mentions === "number" && mentions > 0 ? mentions : 0;
}

/** The order the list is in, as one string, for effects that wait for a new order. */
export const orderOf = (rows: readonly { id: string }[]) =>
  rows.map((row) => row.id).join(" ");
