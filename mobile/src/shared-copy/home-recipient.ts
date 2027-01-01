/**
 * Written by scripts/generate-mobile-shared.ts from shared/home-recipient.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * WHO A MESSAGE WRITTEN ON HOME GOES TO, AND HOW HOME'S "SEND TO" PICKER LISTS THE BOTS: one rule for
 * the web app and OpenBot Mobile (copied there by `bun run mobile:shared`).
 *
 * The design (HANDOFF "Home", the prototype's `homeHeader`, `recipientRows` and `addressHome`): the
 * recipient is always shown, as the pill in the box. A link that names a Bot wins; then the Bot the
 * person picked in the pill; then the one they last sent to from Home, while it is still offered;
 * else the default. A hidden Bot is never picked for them, only by them.
 */

/** What the rule needs of a Bot: its id, its name, and whether the person hid it from their lists. */
export type HomeBot = {
  id: string;
  name?: string;
  hidden?: boolean | null;
};

/**
 * The Bot a message from Home goes to. `bots` are in the person's own order (the rail's, or New
 * chat's). Each choice counts only while it names a Bot in `bots`: a link or a memory of a Bot that
 * was since removed, or was never the person's, falls through to the next.
 *
 * - `linked`: named by the page's link (`?bot=`), which wins even over a hidden Bot the person opened.
 * - `chosen`: picked in the pill on this visit.
 * - `remembered`: the Bot the person last sent to from Home, on this device.
 * - `fallback`: the default Bot (the web app's `fallbackBot`); without one, the first Bot offered.
 */
export function homeRecipient<T extends HomeBot>(
  bots: readonly T[],
  choice: {
    linked?: string | null | undefined;
    chosen?: string | null | undefined;
    remembered?: string | null | undefined;
    fallback?: string | null | undefined;
  } = {},
): T | null {
  const named = (id: string | null | undefined) =>
    id ? bots.find((bot) => bot.id === id) : undefined;
  const offered = (id: string | null | undefined) => {
    const bot = named(id);
    return bot && !bot.hidden ? bot : undefined;
  };
  return (
    named(choice.linked) ??
    named(choice.chosen) ??
    offered(choice.remembered) ??
    offered(choice.fallback) ??
    bots.find((bot) => !bot.hidden) ??
    null
  );
}

/**
 * The rows of Home's "Send to" picker for what is typed in its search, as the prototype's
 * `recipientRows` ranks them: an exact name (or nothing typed) first, then a name that starts with the
 * words, then one that holds them, then a Bot whose description holds them. A Bot that matches
 * nothing is left out. Hidden Bots show only while searching, or when one is the current recipient.
 * Within a rank the current recipient comes first, then the person's own order.
 *
 * A leading `@` is not part of the search: somebody typing a Bot's handle means the Bot.
 */
export function recipientRows<T extends HomeBot>(
  bots: readonly T[],
  typed: string,
  current: string | null | undefined,
  describe: (bot: T) => string = () => "",
): T[] {
  const term = typed.toLowerCase().trim().replace(/^@/, "");
  const rankOf = (bot: T): number => {
    const key = (bot.name ?? "").toLowerCase();
    if (!term || key === term) return 0;
    if (key.startsWith(term)) return 1;
    if (key.includes(term)) return 2;
    if (describe(bot).toLowerCase().includes(term)) return 3;
    return 4;
  };
  return bots
    .map((bot, place) => ({ bot, place, rank: rankOf(bot) }))
    .filter(
      ({ bot, rank }) =>
        rank < 4 && (term !== "" || bot.id === current || !bot.hidden),
    )
    .sort(
      (one, two) =>
        one.rank - two.rank ||
        Number(two.bot.id === current) - Number(one.bot.id === current) ||
        one.place - two.place,
    )
    .map(({ bot }) => bot);
}
