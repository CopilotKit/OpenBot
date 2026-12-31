import type { CSSProperties } from "react";
import { orbColor } from "@/components/agents/bot-orb";
import { conversationTitle } from "@/lib/channels/label";
import type { ChannelSummary } from "@/lib/channels/queries";
import { orbLook } from "@/lib/orb-look";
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
 * A Bot's colours for what the list fills with them: its own colour (`--bot`), from which the row it
 * has open, and its main chat when open, are filled. Stand-ins until the design's per-Bot palette
 * lands as tokens (list.css reads them).
 */
export function botColors(seed: string | undefined): CSSProperties {
  if (!seed) return {};
  return { "--bot": orbColor(orbLook(seed)) } as CSSProperties;
}

/** The order the list is in, as one string, for effects that wait for a new order. */
export const orderOf = (rows: readonly { id: string }[]) =>
  rows.map((row) => row.id).join(" ");
