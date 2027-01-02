/**
 * Who is in a shared conversation, who may take whom out, who may be added, and what New chat sends to start one: the
 * web app's rules and words (app/src/components/channels/group-people.tsx, invite-field.tsx, to-field.tsx,
 * compose-state.ts, app/src/lib/groups.ts, app/src/routes/_authed/_app/channel/new.tsx), kept apart from the screens so
 * a test holds them without a phone. Who may do what to whom is the rule both apps share (shared/people-actions.ts),
 * and New chat's words are shared/'s too (the phone's copies).
 */
import type {
  ConversationMember,
  CreateConversationRequest,
  OrganizationMember,
} from "../api/generated/model";
import {
  type PersonInConversation,
  rowOffers,
} from "../shared-copy/people-actions";

/** The People sheet's title and the line under it, the web app's dialog's. */
export const PEOPLE_TITLE = "People in this conversation";
export const PEOPLE_DESCRIPTION =
  "Everyone here sees the whole conversation. To ask a Bot, start a message with @ and its name.";
/** The one field that adds either. */
export const ADD_PLACEHOLDER = "Add a person or a Bot";
/** Why somebody found can't be picked. */
export const IN_THIS_CONVERSATION = "In this conversation";
export const NOT_SIGNED_IN = "Hasn't signed in yet";
export const DEACTIVATED = "Deactivated";
/** A person with neither a name nor an address, as the web app names them. */
export const UNNAMED_PERSON = "Unnamed member";
/**
 * What New chat says once To: holds people, and the line under To: for a conversation started from another: the
 * web app's own, from shared/ (the phone's copy). The phone kept its own copy of the note, which went stale.
 */
export {
  SHARED_NOTE,
  startedFromLine,
} from "../shared-copy/new-conversation-words";
/**
 * People and no Bot in To:. The web app's words are "Add a Bot to To:, or start your message with @ and a Bot's name.":
 * its To: sits over a message box, and the Bots named in the first message start the conversation. The phone's sheet
 * starts the conversation before anything is said, so a Bot in To: is the only way, and it says only that.
 */
export const SHARED_NEEDS_A_BOT = "Add a Bot to To:";

/** The most people one start may add, and the most Bots one conversation may hold, as the API takes them. */
export const MAX_PEOPLE = 50;
export const MAX_BOTS = 20;
/** How many people a search offers at once, and how long typing rests before it is sent: the web app's. */
export const PEOPLE_OFFERED = 8;
export const SEARCH_DEBOUNCE_MS = 120;

/** A person in the conversation, as its member list names them. */
export type PersonInIt = {
  userId: string;
  email: string;
  name: string | null;
  /** Started it: the one who may take others out, and who can't leave while others are in it. */
  creator: boolean;
};
/**
 * A Bot in the conversation, with what its orb is drawn from as the members list says it (the same for everyone in
 * it, so a Bot somebody else brought in is drawn in its own finish); absent from a server before it.
 */
export type BotInIt = {
  id: string;
  name: string;
  avatarSeed?: string;
  finish?: string | null;
};

/** Its people, in the server's order. */
export function peopleOf(members: readonly ConversationMember[]): PersonInIt[] {
  return members
    .filter((member) => member.kind === "person")
    .map((member) => ({
      userId: member.id,
      email: member.email ?? "",
      name: member.name,
      creator: member.creator ?? false,
    }));
}

/** Its Bots, in the server's order. */
export function botsOf(members: readonly ConversationMember[]): BotInIt[] {
  return members
    .filter((member) => member.kind === "bot")
    .map((member) => ({
      id: member.id,
      name: member.name ?? "",
      ...(member.avatarSeed ? { avatarSeed: member.avatarSeed } : {}),
      ...(member.finish ? { finish: member.finish } : {}),
    }));
}

/** What a person is called: their name, else their address, else the web app's word for neither. */
export function personName(person: {
  name: string | null;
  email: string;
}): string {
  return person.name?.trim() || person.email.trim() || UNNAMED_PERSON;
}

/** Who is in it already, by id and by address, so the search offers them as such. */
export function memberKeys(
  people: readonly { userId: string; email: string }[],
): Set<string> {
  return new Set(
    people.flatMap((person) => [person.userId, person.email.toLowerCase()]),
  );
}

/** Whether `me` started it. */
export function iStarted(
  people: readonly PersonInIt[],
  me: string | undefined,
): boolean {
  return people.some((person) => person.creator && person.userId === me);
}

/** A person as the shared people rule reads them (shared/people-actions.ts). */
export function inConversation(
  person: PersonInIt,
  more: { pending?: boolean; access?: string } = {},
): PersonInConversation {
  return {
    id: person.userId,
    owner: person.creator,
    pending: more.pending ?? false,
    ...(more.access === undefined ? {} : { access: more.access }),
  };
}

/**
 * What a person's row offers, decided by the rule both apps share (`rowOffers`, shared/people-actions.ts): Leave on
 * the reader's own row, except the owner's while anybody else is in it; Remove on anyone else's, for the owner only.
 * Nothing while they are still being added.
 */
export function personAction(
  person: PersonInIt,
  people: readonly PersonInIt[],
  who: { me: string | undefined; joining: boolean },
): "Leave" | "Remove" | null {
  if (who.joining) return null;
  const offers = rowOffers(
    inConversation(person),
    people.map((one) => inConversation(one)),
    who.me,
  );
  if (offers.leave) return "Leave";
  return offers.remove ? "Remove" : null;
}

/**
 * Whether the reader may take a Bot out, the server's own rule: the person who started it, or the Bot's owner (`mine`
 * on the Bot as the reader's list has it), and one Bot always stays.
 */
export function mayRemoveBot(
  botId: string,
  who: { botsInIt: number; iCreated: boolean; mine: ReadonlySet<string> },
): boolean {
  return who.botsInIt > 1 && (who.iCreated || who.mine.has(botId));
}

/**
 * A plain group's Bots, as the server changes them (addConversationBot, removeConversationBot) and the web app's People
 * in this group offers them: another Bot where shared conversations are offered, or in the person's own subthread;
 * one taken out by its owner or the group's, where offered, while two stay (a group is two or more Bots).
 */
export function groupBots(who: {
  offered: boolean;
  subthread: boolean;
  owner: boolean;
  botsInIt: number;
}): { add: boolean; remove: (bot: { mine: boolean }) => boolean } {
  return {
    add: who.offered || who.subthread,
    remove: (bot) => who.offered && who.botsInIt > 2 && (who.owner || bot.mine),
  };
}

/** Why somebody the People sheet's search found can't be added, or null when they can. */
export function addUnavailable(
  person: Pick<OrganizationMember, "id" | "email">,
  inIt: ReadonlySet<string>,
  adding: ReadonlySet<string>,
): string | null {
  if (
    inIt.has(person.id) ||
    inIt.has(person.email.toLowerCase()) ||
    adding.has(person.id)
  )
    return IN_THIS_CONVERSATION;
  return person.email.trim() ? null : NOT_SIGNED_IN;
}

/** Why somebody New chat's search found can't go in To:, or null when they can. */
export function toUnavailable(
  person: Pick<OrganizationMember, "email" | "deactivated">,
): string | null {
  if (person.deactivated) return DEACTIVATED;
  return person.email.trim() ? null : NOT_SIGNED_IN;
}

/** The Bots the reader may bring in: the ones they see in their list, not in it yet, matching what is typed. */
export function botsToInvite<
  B extends { id: string; name: string; hidden?: boolean },
>(mine: readonly B[], inIt: readonly { id: string }[], typed: string): B[] {
  const there = new Set(inIt.map((bot) => bot.id));
  const needle = typed.trim().toLowerCase();
  return mine.filter(
    (bot) =>
      !bot.hidden &&
      !there.has(bot.id) &&
      bot.name.toLowerCase().includes(needle),
  );
}

/** The line under the field once somebody is in. */
export function personAddedLine(person: {
  name: string | null;
  email: string;
}): string {
  return `${personName(person)} was added.`;
}
export function botAddedLine(name: string): string {
  return `${name} was added. Everyone here can ask it now.`;
}

/** What a search for somebody to add is sent as: what was typed, without spaces around it or case. */
export function peopleSearchText(typed: string): string {
  return typed.trim().toLowerCase();
}

/** A Bot in New chat's To:. */
export type ToBot = {
  id: string;
  name: string;
  seed: string | null;
  finish: string | null | undefined;
};
/** A person in New chat's To:, by the address the server adds them by. */
export type ToPerson = { email: string; name: string | null };

/** A Bot added after the others, dropping the earliest once there are {@link MAX_BOTS}, as the web app's To: does. */
export function withBot(bots: readonly ToBot[], bot: ToBot): ToBot[] {
  if (bots.some((one) => one.id === bot.id)) return [...bots];
  return [...bots, bot].slice(-MAX_BOTS);
}

/** A person added after the others; past {@link MAX_PEOPLE} nobody more is offered or taken. */
export function withPerson(
  people: readonly ToPerson[],
  person: ToPerson,
): ToPerson[] {
  const email = person.email.toLowerCase();
  if (
    people.length >= MAX_PEOPLE ||
    people.some((one) => one.email.toLowerCase() === email)
  )
    return [...people];
  return [...people, person];
}

/** Whether To: takes another person. */
export function morePeople(people: readonly ToPerson[]): boolean {
  return people.length < MAX_PEOPLE;
}

/** What Start does with what To: holds. */
export type StartPlan =
  | { kind: "nobody" }
  | { kind: "needsBot" }
  | { kind: "needsAnotherBot" }
  | { kind: "one"; botId: string }
  | { kind: "group"; botIds: string[] }
  | { kind: "shared"; body: CreateConversationRequest };

/**
 * What starting with this To: makes. People make it shared, whatever its number of Bots, and only where the person is
 * offered shared conversations; it needs one Bot at least, since nothing is said yet that could name one. Without
 * people it is today's: one Bot opens its chat, two or more a group, where a person not offered shared conversations
 * picks two or more (the sheet as it has always been).
 */
export function startPlan(to: {
  bots: readonly ToBot[];
  people: readonly ToPerson[];
  offered: boolean;
  startedFrom?: string;
}): StartPlan {
  const botIds = to.bots.map((bot) => bot.id).slice(-MAX_BOTS);
  const people = to.offered ? to.people.slice(0, MAX_PEOPLE) : [];
  if (people.length > 0) {
    if (botIds.length === 0) return { kind: "needsBot" };
    return {
      kind: "shared",
      body: {
        botIds,
        shared: true,
        people: people.map((person) => person.email),
        ...(to.startedFrom ? { startedFrom: to.startedFrom } : {}),
      },
    };
  }
  if (botIds.length === 0) return { kind: "nobody" };
  if (botIds.length === 1) {
    const [only] = botIds;
    return to.offered && only
      ? { kind: "one", botId: only }
      : { kind: "needsAnotherBot" };
  }
  return { kind: "group", botIds };
}

/** The Start button's words for a plan, in the sheet's own voice ("Pick two or more Bots"). */
export function startLabel(plan: StartPlan, to: { bots: readonly ToBot[] }) {
  switch (plan.kind) {
    case "nobody":
      return "Pick Bots and people";
    case "needsBot":
      return SHARED_NEEDS_A_BOT;
    case "needsAnotherBot":
      return "Pick two or more Bots";
    case "one":
      return `Talk to ${to.bots[0]?.name ?? "this Bot"}`;
    case "group":
      return `Start group with ${plan.botIds.length} Bots`;
    case "shared":
      return "Start shared conversation";
  }
}

/** Who a shared conversation started from another one begins with (`from=`). */
export type StartedFrom = {
  /** What the source is called, for the line under To:. */
  name: string;
  /** A group (its own transcript), as against a conversation with one Bot. */
  group: boolean;
  /** Its Bots that the person can use, in its order. */
  bots: ToBot[];
  /** How many of its Bots the person can't use, and so can't bring. */
  leftOut: number;
  /** Its people, the person themselves left out. */
  people: ToPerson[];
};

/**
 * The source's people and Bots as To: starts with them, read with the reads its own screen makes. A shared
 * conversation or two or more Bots is a group (the web app's `opensAsGroup`); its people come from its member list.
 */
export function startedFromOf(
  source: { name: string; botIds: readonly string[]; shared?: boolean },
  members: readonly ConversationMember[] | undefined,
  usable: readonly {
    id: string;
    name: string;
    avatarSeed?: string;
    finish?: string | null;
  }[],
  me: string | undefined,
): StartedFrom {
  const group = source.shared === true || source.botIds.length > 1;
  const bots = source.botIds.flatMap((id) => {
    const bot = usable.find((one) => one.id === id);
    return bot
      ? [
          {
            id,
            name: bot.name,
            seed: bot.avatarSeed ?? null,
            finish: bot.finish,
          },
        ]
      : [];
  });
  return {
    name: source.name,
    group,
    bots,
    leftOut: source.botIds.length - bots.length,
    people: group
      ? peopleOf(members ?? [])
          .filter((person) => person.userId !== me && person.email.trim())
          .slice(0, MAX_PEOPLE)
          .map((person) => ({ email: person.email, name: person.name }))
      : [],
  };
}
