import { useCallback } from "react";
import type { ChannelSummary } from "@/lib/channels/queries";
import { useKeptState } from "@/lib/kept-state";

/** How many of a Bot's conversations the Bots panel lists at a time, and Show more adds. */
export const BOT_CONVERSATIONS_PAGE = 5;

/** What the order needs of a Bot: `lastConversationAt` is the server's (listBots). */
type Ordered = {
  id: string;
  name: string;
  lastConversationAt?: string | null;
};

/** A conversation's place in time, as the roster orders it: its last message, or its start. */
const recencyOf = (channel: ChannelSummary): string =>
  channel.lastMessageAt ?? channel.createdAt;

/**
 * Every Bot, newest conversation first. A Bot's time is the server's `lastConversationAt` or a
 * conversation the live roster has heard about since (a group one counts for each of its Bots),
 * whichever is later: the socket keeps the roster current, so the order moves with a new message
 * without reading every Bot again. ISO date-times compare as strings. Bots with no conversation go
 * last, and Bots on the same time go by name.
 */
export function orderBots<T extends Ordered>(
  bots: readonly T[],
  roster: readonly ChannelSummary[] = [],
): T[] {
  const latest = new Map<string, string>();
  for (const channel of roster) {
    const at = recencyOf(channel);
    for (const id of channel.agentIds) {
      const known = latest.get(id);
      if (!known || at > known) latest.set(id, at);
    }
  }
  const timeOf = (bot: T): string | null => {
    const server = bot.lastConversationAt ?? null;
    const live = latest.get(bot.id) ?? null;
    if (server === null) return live;
    if (live === null) return server;
    // biome-ignore lint/complexity/useMathMinMax: ISO timestamps compared as strings; Math.max would turn them into NaN.
    return live > server ? live : server;
  };
  return [...bots]
    .map((bot) => ({ bot, at: timeOf(bot) }))
    .sort((one, two) => {
      if (one.at !== two.at) {
        if (one.at === null) return 1;
        if (two.at === null) return -1;
        return one.at > two.at ? -1 : 1;
      }
      return one.bot.name.localeCompare(two.bot.name);
    })
    .map(({ bot }) => bot);
}

/**
 * The one Bot open in the panel, with its conversations under it: none at first, and never more than
 * one. Opening a Bot closes the one that was open. Held above the sidebar (`useKeptState`), so it
 * stays open while the window narrows to the sidebar's sheet and widens again, and never stored, so
 * every visit starts with every Bot closed.
 */
export function useOpenBot(): {
  openId: string | null;
  open: (id: string) => void;
  close: () => void;
} {
  const [openId, setOpenId] = useKeptState<string | null>("bots.open", null);
  const open = useCallback((id: string) => setOpenId(id), [setOpenId]);
  const close = useCallback(() => setOpenId(null), [setOpenId]);
  return { openId, open, close };
}
