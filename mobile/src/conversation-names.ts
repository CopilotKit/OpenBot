/**
 * EVERYONE A CONVERSATION'S LINES NAME, IN IT OR NOT, as the web app names them (app/src/lib/groups.ts `namedPeople`,
 * `namedBots`, and app/src/components/agents/known-bots.tsx).
 *
 * The phone named people from the members list alone, so everything said, asked or stopped by somebody who had left
 * read "Someone who left", and a Bot taken out "A Bot no longer here" (or, in a plain group, the wrong Bot). The server
 * names them on every page of lines (`formerMembers`: those the page names who are no longer in it), so the names here
 * are the members and the former members together, a member winning (one who left and came back is in it again).
 *
 * A BOT SOMEBODY ELSE BROUGHT IN IS DRAWN IN ITS OWN FINISH. Its orb came from the reader's own Bots list alone, so a
 * colleague's private Bot was the blank orb. The members list and the pages say what every Bot's orb is drawn from (its
 * seed and saved finish, the same for everyone in it), so a Bot is drawn from the reader's own record of it, else from
 * what the conversation says of it, else neutral: never from its seed alone, never a colour from its id.
 *
 * It imports nothing from the phone, so it can be tested without one.
 */
import type {
  ConversationMember,
  FormerConversationMember,
} from "./api/generated/model";
import { BOT_NO_LONGER_HERE } from "./shared-copy/conversation-names";

/** A page of lines as far as names go: who it names that is no longer in the conversation. */
type NamingPage = { formerMembers?: readonly FormerConversationMember[] };

/**
 * Who every page read names that is no longer in it, each once: later reads win. Undefined when nobody, so a page
 * from a conversation nobody left (or a server from before) holds nothing extra.
 */
export function formerIn(
  ...reads: readonly (NamingPage | undefined)[]
): FormerConversationMember[] | undefined {
  const all = new Map<string, FormerConversationMember>();
  for (const read of reads)
    for (const member of read?.formerMembers ?? [])
      all.set(`${member.kind}:${member.id}`, member);
  return all.size ? [...all.values()] : undefined;
}

/** A page holding `former` as who it names that left, or the page as it was when that changes nothing. */
export function withFormer<P extends NamingPage>(
  page: P,
  former: readonly FormerConversationMember[] | undefined,
): P {
  if (
    !former ||
    JSON.stringify(former) === JSON.stringify(page.formerMembers ?? [])
  )
    return page;
  return { ...page, formerMembers: [...former] };
}

/** A person as the lines name them: their name, else their address; empty when neither (the fallback says them). */
function personName(member: { name?: string | null; email?: string }) {
  return member.name?.trim() || member.email?.trim() || "";
}

/**
 * Every person the lines can name, by id: those who left first, then those in it now, who win. A person with neither
 * a name nor an address isn't listed, so the shared fallback says them.
 */
export function namedPeople(
  members: readonly ConversationMember[] | undefined,
  former: readonly FormerConversationMember[] | undefined,
): Map<string, string> {
  const named = new Map<string, string>();
  for (const member of [...(former ?? []), ...(members ?? [])]) {
    if (member.kind !== "person") continue;
    const name = personName(member);
    if (name) named.set(member.id, name);
    else named.delete(member.id);
  }
  return named;
}

/** A Bot as the lines name and draw it. */
export type NamedBot = {
  id: string;
  name: string;
  /** Its orb's seed; null where nobody says one (drawn neutral, never from its id). */
  seed: string | null;
  /** Its saved finish, always passed with its seed. */
  finish: string | null;
  /** Whether it is in the conversation now, as against taken out. */
  here: boolean;
};

/** The reader's own record of a Bot (listBots). */
type OwnBot = {
  id: string;
  name: string;
  avatarSeed?: string | null;
  finish?: string | null;
};

/**
 * Every Bot the lines can name, by id: those taken out, then those in it now (`ids`, in the conversation's order: the
 * members list's, else the conversation's own). Each is named as the conversation names it, else as the reader's own
 * record does, else `unnamed` (in it) or "A Bot no longer here" (taken out); and drawn from the reader's own record of it, else from what the conversation says of
 * it (members, then the pages), the same for everyone in it.
 */
export function namedBots(
  ids: readonly string[],
  members: readonly ConversationMember[] | undefined,
  former: readonly FormerConversationMember[] | undefined,
  own: readonly OwnBot[] | undefined,
  unnamed: string,
): Map<string, NamedBot> {
  const listed = (members ?? []).filter((member) => member.kind === "bot");
  const out = new Map<string, NamedBot>();
  const add = (
    id: string,
    said: { name?: string | null; avatarSeed?: string; finish?: string | null },
    here: boolean,
  ) => {
    const mine = own?.find((bot) => bot.id === id);
    // The reader's own record whole, else the conversation's whole: a seed never goes with another record's finish.
    const look = mine ?? said;
    out.set(id, {
      id,
      name:
        said.name?.trim() ||
        mine?.name?.trim() ||
        (here ? unnamed : BOT_NO_LONGER_HERE),
      seed: look.avatarSeed || null,
      finish: look.finish ?? null,
      here,
    });
  };
  for (const member of former ?? [])
    if (member.kind === "bot") add(member.id, member, false);
  for (const id of ids) {
    out.delete(id);
    add(id, listed.find((member) => member.id === id) ?? {}, true);
  }
  return out;
}

/** The Bots in the conversation now, in its order. */
export function botsHere(bots: ReadonlyMap<string, NamedBot>): NamedBot[] {
  return [...bots.values()].filter((bot) => bot.here);
}

/** Every Bot's name by id, for the lines and their cards. */
export function botNames(
  bots: ReadonlyMap<string, NamedBot>,
): Map<string, string> {
  return new Map([...bots.values()].map((bot) => [bot.id, bot.name]));
}
