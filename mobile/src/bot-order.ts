import type { Bot } from "./api";

/** What the order needs of a Bot, all of it from listBots. */
export type OrderedBot = Pick<Bot, "id" | "name"> &
  Partial<
    Pick<Bot, "lastConversationAt" | "createdAt" | "pinned" | "assignedToMe">
  >;

/** The latest of some date-times, in milliseconds, or null when none is given or readable. */
function latestOf(...times: (string | null | undefined)[]): number | null {
  let latest: number | null = null;
  for (const time of times) {
    const at = time ? Date.parse(time) : Number.NaN;
    if (!Number.isNaN(at) && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

/**
 * The order of a person's Bots, as the web app's sidebar lists them (app/src/lib/bots/panel.ts,
 * `orderBots`): pinned first (a Bot an administrator assigned the person counts as pinned), then
 * the rest, each part newest first, a Bot's time being the later of when it was made and its newest
 * conversation. So a Bot just made heads the list before anybody has talked to it. A Bot with no time
 * at all goes last, and Bots on the same time go by name. app/tests/bot-order.test.ts holds this and
 * the web app's to the same answers.
 *
 * Found in dogfooding (14 Dec 2026): in the server's order, oldest first, a new Bot was at the bottom.
 */
export function orderBots<T extends OrderedBot>(bots: readonly T[]): T[] {
  return [...bots]
    .map((bot) => ({
      bot,
      at: latestOf(bot.lastConversationAt, bot.createdAt),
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
