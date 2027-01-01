/**
 * Written by scripts/generate-mobile-shared.ts from shared/mentionable.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * WHOM `@` OFFERS, THE ONE RULE (the design's picker), on the web and on the phone.
 *
 * In the new design, every Bot the person can use now, in any conversation, old or new, a main chat,
 * a subthread, a group or a shared one: never only the Bots already in it. "Can use" is the person's
 * own Bot list as their Bot list shows it (`shows`: never the coordinator), and a Bot already in the
 * conversation stays offered even where that list doesn't show it. Today's design (`anyBot` false)
 * offers the conversation's own Bots, as it always has.
 *
 * Where a place narrows whom a tag may name (`taggable`: not a main chat's own Bot), that narrows it
 * further. Used by the web app's message boxes (app/src/components/channels) and the phone's shared
 * conversation (its copy in mobile/src/shared-copy/, written by `bun run mobile:shared`). It imports
 * nothing, so the phone's copy is this file word for word.
 */
export function mentionableIds({
  usable,
  inIt,
  shows,
  anyBot,
  taggable,
}: {
  /** The person's Bots, as their Bot list reads them; absent while it is read. */
  usable: readonly { id: string }[] | undefined;
  /** The Bots in the conversation now. */
  inIt: readonly string[];
  /** Whether the person's Bot list shows a Bot. */
  shows: (botId: string) => boolean;
  /** The new design: any usable Bot, not only those in it. */
  anyBot: boolean;
  taggable?: ((botId: string) => boolean) | undefined;
}): string[] {
  // Until the person's Bots are read, the Bots in it, so @ never opens empty.
  if (!anyBot || !usable) return [...inIt];
  const ids = usable
    .map((bot) => bot.id)
    .filter((id) => shows(id) || inIt.includes(id));
  return taggable ? ids.filter(taggable) : ids;
}
