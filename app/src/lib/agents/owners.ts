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

/** Said of a Bot nobody owns, which OpenBot made for everyone. */
export const EVERYONE = "For everyone in the organization";
/** Said of the caller's own Bot. */
export const YOURS = "Yours";
/** Said of somebody else's Bot when the server didn't say whose: one from before `owner`. */
export const SOMEBODY_ELSE = "Another person's";

/** Whether nobody owns it: OpenBot made it for everyone, or it comes with OpenBot. */
function forEveryone(bot: AgentProfile): boolean {
  return bot.ownerless === true || bot.systemOwned;
}

/** The person a Bot belongs to, by name, or the address they sign in with when nothing named them. */
export function ownerName(bot: AgentProfile): string | null {
  if (!bot.owner) return null;
  return bot.owner.name?.trim() || bot.owner.email;
}

/** Whose it is, in a word or two: "Yours", the owner's name, or that it is everyone's. */
export function ownerLabel(bot: AgentProfile): string {
  if (bot.mine) return YOURS;
  if (forEveryone(bot)) return EVERYONE;
  return ownerName(bot) ?? SOMEBODY_ELSE;
}

/**
 * What a switch for this Bot is called to somebody who can't see the row: its name and whose it is,
 * so that six switches are not all called "General Assistant". Somebody else's named owner comes
 * with their address, as their row shows it, since two people can share a name.
 */
export function botWithOwner(bot: AgentProfile): string {
  const named = !bot.mine && bot.owner?.name?.trim();
  return named
    ? `${bot.name}, ${named} (${bot.owner?.email})`
    : `${bot.name}, ${ownerLabel(bot)}`;
}

/**
 * Whether each of these Bots is known to be a different person's: every one is yours or names its
 * owner, and no owner comes twice. Only then can a row say "6 people each have one".
 */
export function onePerPerson(bots: readonly AgentProfile[]): boolean {
  const owners = bots.map((bot) => (bot.mine ? "\u0000me" : bot.owner?.id));
  return (
    owners.every((owner) => owner !== undefined) &&
    new Set(owners).size === owners.length
  );
}

/** One row of a list of Bots: a Bot of its own, or every person's Bot of one name. */
export type BotEntry =
  | { kind: "bot"; bot: AgentProfile }
  | { kind: "copies"; name: string; bots: AgentProfile[] };

const byName = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: "base" });

/** Yours first, then by whose it is. */
function byOwner(a: AgentProfile, b: AgentProfile): number {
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
export function botEntries(bots: readonly AgentProfile[]): BotEntry[] {
  const owned = new Map<string, AgentProfile[]>();
  const single: AgentProfile[] = [];
  for (const bot of bots) {
    if (forEveryone(bot)) {
      single.push(bot);
      continue;
    }
    const held = owned.get(bot.name);
    if (held) held.push(bot);
    else owned.set(bot.name, [bot]);
  }
  const entries: BotEntry[] = single.map((bot) => ({ kind: "bot", bot }));
  for (const [name, group] of owned) {
    const first = group[0];
    if (!first) continue;
    if (group.length === 1) entries.push({ kind: "bot", bot: first });
    else entries.push({ kind: "copies", name, bots: [...group].sort(byOwner) });
  }
  const nameOf = (entry: BotEntry) =>
    entry.kind === "bot" ? entry.bot.name : entry.name;
  return entries.sort((a, b) => {
    const named = byName(nameOf(a), nameOf(b));
    if (named !== 0) return named;
    // Among same-named rows: the gathered copies first, then each Bot by whose it is.
    if (a.kind !== b.kind) return a.kind === "copies" ? -1 : 1;
    return a.kind === "bot" && b.kind === "bot" ? byOwner(a.bot, b.bot) : 0;
  });
}
