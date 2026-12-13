import type { AgentProfile } from "./queries";

/**
 * Whose a Bot is, as Admin's lists of every Bot say it, so that two Bots of the same name are never
 * two identical rows.
 *
 * Each person gets their own copy of a Bot OpenBot starts with, all under the one name, so a list of
 * every Bot in the organization (listBots with scope=organization) can hold "General Assistant" once
 * per person. The server names each one's owner there (`owner`); this turns that into the words a
 * row shows, and gathers the copies under one row an admin can open.
 */

/** What these words are read from: a Bot from the list of Bots, or anything that carries the same. */
export type OwnedBot = Pick<
  AgentProfile,
  "id" | "name" | "mine" | "systemOwned" | "owner" | "ownerless"
>;

/** Said of a Bot nobody owns, which OpenBot made for everyone. */
export const EVERYONE = "For everyone in the organization";
/** Said of the caller's own Bot. */
export const YOURS = "Yours";
/** Said of somebody else's Bot when the server didn't say whose: one from before `owner`. */
export const SOMEBODY_ELSE = "Another person's";

/** Whether nobody owns it: OpenBot made it for everyone, or it comes with OpenBot. */
function forEveryone(bot: OwnedBot): boolean {
  return bot.ownerless === true || bot.systemOwned;
}

/** The person a Bot belongs to, by name, or the address they sign in with when nothing named them. */
export function ownerName(bot: OwnedBot): string | null {
  if (!bot.owner) return null;
  return bot.owner.name?.trim() || bot.owner.email;
}

/** Whose it is, in a word or two: "Yours", the owner's name, or that it is everyone's. */
export function ownerLabel(bot: OwnedBot): string {
  if (bot.mine) return YOURS;
  if (forEveryone(bot)) return EVERYONE;
  return ownerName(bot) ?? SOMEBODY_ELSE;
}

/**
 * What a switch for this Bot is called to somebody who can't see the row: its name and whose it is,
 * so that six switches are not all called "General Assistant". Somebody else's named owner comes
 * with their address, as their row shows it, since two people can share a name.
 */
export function botWithOwner(bot: OwnedBot): string {
  const named = !bot.mine && bot.owner?.name?.trim();
  return named
    ? `${bot.name}, ${named} (${bot.owner?.email})`
    : `${bot.name}, ${ownerLabel(bot)}`;
}

/**
 * Whose one Bot is, as a sentence for the top of its own screen under Admin, where its name alone
 * could be anybody's copy: "General Assistant is yours.", "General Assistant is Sam Lee's
 * (slee@example.com).", "Knowledge is for everyone in the organization." Nothing when the server
 * didn't say whose.
 */
export function whoseSentence(bot: OwnedBot): string | null {
  if (bot.mine) return `${bot.name} is yours.`;
  if (forEveryone(bot))
    return `${bot.name} is for everyone in the organization.`;
  if (!bot.owner) return null;
  const named = bot.owner.name?.trim();
  return named
    ? `${bot.name} is ${named}'s (${bot.owner.email}).`
    : `${bot.name} is ${bot.owner.email}'s.`;
}

/**
 * The name each Bot goes by where it is one word in a sentence, a menu or a picker: its own name
 * when no other Bot here has it, and otherwise its name with whose it is, "General Assistant (Sam
 * Lee)". Two people of the same name with Bots of the same name are told apart by their addresses,
 * "General Assistant (Sam Lee, slee@example.com)", as their rows show them.
 *
 * Only the names that repeat are lengthened, so a person's own list of their own Bots reads as it
 * always has, and only Admin's list of every Bot, where each person has their own copy of the Bots
 * OpenBot starts with, says whose they are.
 */
export function botLabels(bots: readonly OwnedBot[]): Map<string, string> {
  const byName = new Map<string, OwnedBot[]>();
  for (const bot of bots) {
    const held = byName.get(bot.name);
    if (held) {
      if (!held.some((one) => one.id === bot.id)) held.push(bot);
    } else byName.set(bot.name, [bot]);
  }
  const labels = new Map<string, string>();
  for (const [name, group] of byName) {
    if (group.length === 1) {
      const only = group[0] as OwnedBot;
      labels.set(only.id, name);
      continue;
    }
    // Owner names that come twice among this name's Bots: those need the address too.
    const seen = new Map<string, number>();
    for (const bot of group) {
      const owner = !bot.mine && ownerName(bot);
      if (owner) seen.set(owner, (seen.get(owner) ?? 0) + 1);
    }
    for (const bot of group) {
      const owner = ownerName(bot);
      const whose = bot.mine
        ? "yours"
        : forEveryone(bot)
          ? "for everyone"
          : owner
            ? (seen.get(owner) ?? 0) > 1 && owner !== bot.owner?.email
              ? `${owner}, ${bot.owner?.email}`
              : owner
            : "another person's";
      labels.set(bot.id, `${name} (${whose})`);
    }
  }
  return labels;
}

/**
 * A Bot's name with whose it is, as `botLabels` writes a name that repeats, for a sentence that
 * names a few Bots picked from Admin's list of every Bot, where any person's copy of a Bot could be
 * the one picked: "General Assistant (Sam Lee)", "General Assistant (yours)". A Bot made for
 * everyone keeps its name alone, as it has no copies.
 */
export function labelWithOwner(bot: OwnedBot): string {
  if (forEveryone(bot)) return bot.name;
  if (bot.mine) return `${bot.name} (yours)`;
  const owner = ownerName(bot);
  return owner ? `${bot.name} (${owner})` : `${bot.name} (another person's)`;
}

/**
 * Whether each of these Bots is known to be a different person's: every one is yours or names its
 * owner, and no owner comes twice. Only then can a row say "6 people each have one".
 */
export function onePerPerson(bots: readonly OwnedBot[]): boolean {
  const owners = bots.map((bot) => (bot.mine ? "\u0000me" : bot.owner?.id));
  return (
    owners.every((owner) => owner !== undefined) &&
    new Set(owners).size === owners.length
  );
}

/** One row of a list of Bots: a Bot of its own, or every person's Bot of one name. */
export type BotEntry<T extends OwnedBot = AgentProfile> =
  | { kind: "bot"; bot: T }
  | { kind: "copies"; name: string; bots: T[] };

const byName = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: "base" });

/** Yours first, then by whose it is. */
function byOwner(a: OwnedBot, b: OwnedBot): number {
  if (a.mine !== b.mine) return a.mine ? -1 : 1;
  return byName(ownerLabel(a), ownerLabel(b));
}

/**
 * The Bots as a list's rows: Bots people own that share a name gathered under one row, and every
 * other Bot a row of its own. In name order, and within a name, yours first and then by owner.
 *
 * Gathered by name, not by the starter Bot they came from: the list of every Bot leaves
 * `packageBotId` out of somebody else's private Bot, so the name is what an admin's list has, and it
 * is also what made the rows look the same. A Bot made for everyone is never gathered, and a single
 * Bot of a name is not either: a row that opens onto one row says nothing a plain row doesn't.
 */
export function botEntries<T extends OwnedBot>(
  bots: readonly T[],
): BotEntry<T>[] {
  const owned = new Map<string, T[]>();
  const single: T[] = [];
  for (const bot of bots) {
    if (forEveryone(bot)) {
      single.push(bot);
      continue;
    }
    const held = owned.get(bot.name);
    if (held) held.push(bot);
    else owned.set(bot.name, [bot]);
  }
  const entries: BotEntry<T>[] = single.map((bot) => ({ kind: "bot", bot }));
  for (const [name, group] of owned) {
    const first = group[0];
    if (!first) continue;
    if (group.length === 1) entries.push({ kind: "bot", bot: first });
    else entries.push({ kind: "copies", name, bots: [...group].sort(byOwner) });
  }
  const nameOf = (entry: BotEntry<T>) =>
    entry.kind === "bot" ? entry.bot.name : entry.name;
  return entries.sort((a, b) => {
    const named = byName(nameOf(a), nameOf(b));
    if (named !== 0) return named;
    // Among same-named rows: the gathered copies first, then each Bot by whose it is.
    if (a.kind !== b.kind) return a.kind === "copies" ? -1 : 1;
    return a.kind === "bot" && b.kind === "bot" ? byOwner(a.bot, b.bot) : 0;
  });
}

/**
 * `botEntries` for a list read a page at a time in the server's name order (listBots
 * `orderBy=name`): the same rows, gathered the same way, but in the order the Bots came, so a page
 * read later adds rows under the ones already drawn and never moves them.
 */
export function pagedBotEntries<T extends OwnedBot>(
  bots: readonly T[],
): BotEntry<T>[] {
  const owned = new Map<string, T[]>();
  for (const bot of bots) {
    if (forEveryone(bot)) continue;
    const held = owned.get(bot.name);
    if (held) held.push(bot);
    else owned.set(bot.name, [bot]);
  }
  const entries: BotEntry<T>[] = [];
  const drawn = new Set<string>();
  for (const bot of bots) {
    const group = forEveryone(bot) ? undefined : owned.get(bot.name);
    if (!group || group.length === 1) {
      entries.push({ kind: "bot", bot });
      continue;
    }
    if (drawn.has(bot.name)) continue;
    drawn.add(bot.name);
    entries.push({
      kind: "copies",
      name: bot.name,
      bots: [...group].sort(byOwner),
    });
  }
  return entries;
}

/** The Bots in the order their rows are drawn: by name, and within a name yours first, then by owner. */
export function inRowOrder<T extends OwnedBot>(bots: readonly T[]): T[] {
  return botEntries(bots).flatMap((entry) =>
    entry.kind === "bot" ? [entry.bot] : entry.bots,
  );
}
