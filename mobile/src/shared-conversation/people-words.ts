/**
 * The People sheet's words and rules in the new design: the handoff's people panel (its `groupPanel`, `groupForm`,
 * `leave` and `removeMember`), said of a conversation, as OpenBot names a shared one. Kept apart from the screen so a
 * test holds them without a phone. It imports types only.
 */
import type { Conversation, ConversationMember } from "../api/generated/model";
import { shownTitle } from "../shared-copy/conversation-title";
import {
  leaveConversationOutcome,
  rowOffers,
} from "../shared-copy/people-actions";
import {
  inConversation,
  NOT_SIGNED_IN,
  type PersonInIt,
  peopleOf,
  personName,
} from "./people-rules";

/** The line at the top of the sheet. */
export const PEOPLE_COPY =
  "Everyone here can see the whole conversation. Mention a Bot with @ to ask it a question.";
export const PEOPLE_SECTION = "People";
export const BOTS_SECTION = "Bots";
export const ADD_SOMEONE = "Add someone";
export const ADD_A_BOT = "Add a Bot";
/** Under a Bot's name: tapping it starts a message to it. */
export const MENTION_IN_CONVERSATION = "Mention in conversation";
/**
 * Under the owner's name, as the web app's new People panel says it: the person who started it until they make
 * somebody else the owner, so never "started it", which stops being true once it is handed over.
 */
export const OWNER = "Owner";
/** The owner's button on somebody else's row, and its confirmation's action. */
export const MAKE_OWNER = "Make owner";
/** When the server gives no words of its own for a hand-over that failed: the web app's. */
export const OWNER_NOT_CHANGED = "The owner could not be changed.";
/** The add sheets' lines. */
export const ADD_SOMEONE_COPY = "New members can see the whole conversation.";
export const ADD_A_BOT_COPY = "Everyone here can ask this Bot.";
export const ADD = "Add";
export const NOBODY_TO_ADD = "Everyone in your organization is here.";

/** How many are picked in an add sheet. */
export function selectedCount(count: number): string {
  return `${count} selected`;
}

/** What a confirmation asks, says and its button. Leaving and taking out always ask first. */
export type Confirmation = { title: string; body: string; action: string };

/**
 * Leave, as the web app's Leave dialog asks it: naming the conversation in quotes by its title
 * ({@link conversationCalled}), else "this conversation", in the words both apps share (shared-copy/people-actions.ts).
 */
export function leaveConfirmation(
  conversation: string | undefined,
): Confirmation {
  return {
    title: "Leave this conversation?",
    body: leaveConversationOutcome(conversation),
    action: "Leave",
  };
}

export function removePersonConfirmation(name: string): Confirmation {
  return {
    title: `Remove ${name}?`,
    body: "They'll lose access to this conversation. Previous messages will stay here.",
    action: "Remove",
  };
}

export function removeBotConfirmation(name: string): Confirmation {
  return {
    title: `Remove ${name}?`,
    body: "Everyone here will lose access to this Bot in this conversation. Previous messages will stay here.",
    action: "Remove",
  };
}

/** Before handing it over, the web app's question (app/src/components/shared-conversation/people-panel.tsx). */
export function makeOwnerConfirmation(name: string): Confirmation {
  return {
    title: `Make ${name} the owner?`,
    body: "They'll decide who is in this conversation, and you'll be able to leave it.",
    action: MAKE_OWNER,
  };
}

/** The line once it is handed over, the web app's. */
export function ownerNowSaid(name: string): string {
  return `${name} is the owner now.`;
}

/** What the sheet draws on one person's row, read from the member list alone. */
export type PersonOffers = {
  person: PersonInIt;
  title: string;
  self: boolean;
  status: "member" | "pending";
  line: string | undefined;
  action: "Leave" | "Remove" | null;
  makeOwner: boolean;
};

/**
 * Every person's row as the sheet draws it, from the member list as the server answers it: who is the owner, and what
 * each row offers the reader, so it follows the owner the moment the list changes. `busy` holds the rows with a write
 * out; `offered` is whether the person is offered shared conversations at all.
 */
export function personRows(
  members: readonly ConversationMember[],
  who: { me: string | undefined; busy: ReadonlySet<string>; offered: boolean },
): PersonOffers[] {
  const people = peopleOf(members);
  const byId = new Map(
    members
      .filter((member) => member.kind === "person")
      .map((member) => [member.id, member]),
  );
  const statusOf = (person: PersonInIt) => {
    const member = byId.get(person.userId);
    return member ? memberStatus(member) : "member";
  };
  // Who may do what to whom: the rule both apps share (shared/people-actions.ts), from the whole list.
  const everyone = people.map((person) =>
    inConversation(person, {
      pending: statusOf(person) === "pending",
      access: byId.get(person.userId)?.access,
    }),
  );
  return peopleInOrder(people, who.me).map(({ person, title, self }) => {
    const status = statusOf(person);
    const busy = who.busy.has(person.userId);
    const offers = rowOffers(
      everyone.find((one) => one.id === person.userId) ??
        inConversation(person),
      everyone,
      who.me,
    );
    const action =
      busy && !self
        ? null
        : offers.leave
          ? "Leave"
          : offers.remove
            ? "Remove"
            : null;
    return {
      person,
      title,
      self,
      status,
      line: personLine(person, status),
      action,
      // Not while a write on their row is out.
      makeOwner: who.offered && !busy && offers.makeOwner,
    };
  });
}

/**
 * A person's status in it: in it, or added before they signed in to the organization (S6 `status: pending`). A value
 * the app doesn't know, or none (a server from before pending people), reads as in it.
 *
 * S6 SEAM: the generated ConversationMember doesn't carry `status` yet (it lands with S6's members commit), so it is
 * read off the answer as it came; once generated, read `member.status` directly.
 */
export function memberStatus(member: ConversationMember): "member" | "pending" {
  const status: unknown = (member as { status?: unknown }).status;
  return status === "pending" ? "pending" : "member";
}

/** The line under a person's name: pending, or the owner, or nothing. */
export function personLine(
  person: PersonInIt,
  status: "member" | "pending",
): string | undefined {
  if (status === "pending") return NOT_SIGNED_IN;
  return person.creator ? OWNER : undefined;
}

/** A person's row as the sheet draws it: the reader is "You", and first. */
export function peopleInOrder<P extends PersonInIt>(
  people: readonly P[],
  me: string | undefined,
): { person: P; title: string; self: boolean }[] {
  const mine = people.filter((person) => person.userId === me);
  const others = people.filter((person) => person.userId !== me);
  return [...mine, ...others].map((person) => ({
    person,
    title: person.userId === me ? "You" : personName(person),
    self: person.userId === me,
  }));
}

/**
 * The conversation as a confirmation names it, as the web app's Leave dialog does: its title, what every list calls it
 * (shared-copy/conversation-title.ts `shownTitle`: its name, else the first words, else who else is in it), never the
 * name OpenBot gave it from its Bots. Undefined while the conversation isn't read, so the words say "this
 * conversation".
 */
export function conversationCalled(
  conversation:
    | Pick<Conversation, "summary" | "opening" | "others">
    | undefined,
): string | undefined {
  return conversation
    ? shownTitle({ ...conversation, main: false }, "")
    : undefined;
}
