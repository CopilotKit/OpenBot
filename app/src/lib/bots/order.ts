/**
 * What the order needs of a Bot, all of it from listBots: `lastConversationAt` (its newest
 * conversation), `createdAt` (when it was made, absent from a server older than it), and whether the
 * person pinned it or an administrator assigned it to them.
 */
export type OrderedBot = {
  id: string;
  name: string;
  lastConversationAt?: string | null;
  createdAt?: string;
  pinned?: boolean;
  assignedToMe?: boolean;
};

/** What the order needs of a conversation the live roster holds (`ChannelSummary`). */
export type RosterConversation = {
  agentIds: readonly string[];
  lastMessageAt?: string | null;
  createdAt: string;
};

/**
 * The latest of some date-times, in milliseconds, or null when none is given or readable. Read as
 * dates, not compared as strings: the server writes some to the millisecond and some to the second.
 */
function latestOf(...times: (string | null | undefined)[]): number | null {
  let latest: number | null = null;
  for (const time of times) {
    const at = time ? Date.parse(time) : Number.NaN;
    if (!Number.isNaN(at) && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

/**
 * THE ORDER OF A PERSON'S BOTS, wherever one list holds them all: the sidebar's Bots, the To: of a
 * new conversation, the opendots skin's Bots. Pinned first (a Bot an administrator assigned the person
 * counts as pinned, as on the Bots page), then the rest, each part newest first, as ChatGPT's GPTs,
 * Gemini's Gems and Claude's Projects are listed. A Bot's time is the latest of when it was made, its
 * newest conversation on the server (`lastConversationAt`), and a conversation the live roster has
 * heard about since (a conversation with no message yet counts from its start, and a group one counts
 * for each of its Bots). So a Bot just made heads the list before anybody has talked to it, and stays
 * there after a reload until another Bot is made or talked to; and the order moves with a new message
 * without reading every Bot again. A Bot with no time at all (no conversation, from a server too old
 * to say when it was made) goes last, and Bots on the same time go by name.
 *
 * Found in dogfooding (14 Dec 2026): ordered by conversations alone, a new Bot, which has none, went
 * to the bottom of the sidebar. OpenBot Mobile orders its Bots by this same rule
 * (mobile/src/bot-order.ts), and mobile/tests/bot-order.test.ts holds the two to the same answers.
 * Pickers you type into (the command palette, the Bot switcher) list Bots by name, as a search does.
 */
export function orderBots<T extends OrderedBot>(
  bots: readonly T[],
  roster: readonly RosterConversation[] = [],
): T[] {
  const heard = new Map<string, number>();
  for (const channel of roster) {
    const at = latestOf(channel.lastMessageAt ?? channel.createdAt);
    if (at === null) continue;
    for (const id of channel.agentIds)
      heard.set(id, Math.max(at, heard.get(id) ?? at));
  }
  const timeOf = (bot: T): number | null => {
    const own = latestOf(bot.lastConversationAt, bot.createdAt);
    const live = heard.get(bot.id) ?? null;
    if (own === null) return live;
    return live === null ? own : Math.max(own, live);
  };
  return [...bots]
    .map((bot) => ({
      bot,
      at: timeOf(bot),
      pinned: bot.pinned === true || bot.assignedToMe === true,
    }))
    .sort((one, two) => {
      if (one.pinned !== two.pinned) return one.pinned ? -1 : 1;
      if (one.at !== two.at) {
        if (one.at === null) return 1;
        if (two.at === null) return -1;
        return two.at - one.at;
      }
      return one.bot.name.localeCompare(two.bot.name);
    })
    .map(({ bot }) => bot);
}
