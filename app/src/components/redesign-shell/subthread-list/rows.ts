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
  seed: string | null | undefined,
  saved: string | null | undefined,
): { "data-finish"?: string } {
  return seed ? finishAttributes(seed, saved) : {};
}

/** The order the list is in, as one string, for effects that wait for a new order. */
export const orderOf = (rows: readonly { id: string }[]) =>
  rows.map((row) => row.id).join(" ");
