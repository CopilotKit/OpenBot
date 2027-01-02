import type { Bot } from "./api";
import type { BotOrder } from "./api/generated/model";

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

/**
 * A person's Bots in the order they arranged them (getBotOrder), where the server keeps one
 * (`deployment.personalOrder`): the same order the web app and OpenBot Desktop show, so moving a
 * Bot on one moves it here too. The phone lists Bots without groups, so a group's Bots stand where
 * the group does, in its order. A Bot the order doesn't name yet (one listed a moment after the order
 * was read) goes after them by {@link orderBots}; one the order names but the list doesn't have is
 * left out. With no order, {@link orderBots} alone.
 */
export function inPersonalOrder<T extends OrderedBot>(
  bots: readonly T[],
  order: BotOrder | null | undefined,
): T[] {
  if (!order) return orderBots(bots);
  const byId = new Map(bots.map((bot) => [bot.id, bot]));
  const ordered: T[] = [];
  const take = (botId: string) => {
    const bot = byId.get(botId);
    if (!bot) return;
    ordered.push(bot);
    byId.delete(botId);
  };
  for (const entry of order.entries) {
    if (entry.kind === "bot" && entry.bot) take(entry.bot.botId);
    else if (entry.kind === "group" && entry.group)
      for (const bot of entry.group.bots) take(bot.botId);
    // A kind this app doesn't know (a newer server) is left out, never guessed at.
  }
  return [...ordered, ...orderBots([...byId.values()])];
}

/**
 * The order every Bot picker uses (./use-pickable-bots.ts): the person's own where this OpenBot keeps one
 * (`personalOrder`), else {@link orderBots}. An order read from a server that keeps none is never used.
 */
export function inPickerOrder<T extends OrderedBot>(
  bots: readonly T[],
  order: BotOrder | null | undefined,
  personalOrder: boolean,
): T[] {
  return inPersonalOrder(bots, personalOrder ? order : null);
}
