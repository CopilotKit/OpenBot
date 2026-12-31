/**
 * The People sheet's words and rules in the new design: the handoff's people panel (its `groupPanel`, `groupForm`,
 * `leave` and `removeMember`), said of a conversation, as OpenBot names a shared one. Kept apart from the screen so a
 * test holds them without a phone. It imports types only.
 */
import type { ConversationMember } from "../api/generated/model";
import { NOT_SIGNED_IN, type PersonInIt, personName } from "./people-rules";

/** The line at the top of the sheet. */
export const PEOPLE_COPY =
  "Everyone here can see the whole conversation. Mention a Bot with @ to ask it a question.";
export const PEOPLE_SECTION = "People";
export const BOTS_SECTION = "Bots";
export const ADD_SOMEONE = "Add someone";
export const ADD_A_BOT = "Add a Bot";
/** Under a Bot's name: tapping it starts a message to it. */
export const MENTION_IN_CONVERSATION = "Mention in conversation";
/** Under the name of who started it (its owner). */
export const STARTED_IT = "Started this conversation";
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

export function leaveConfirmation(conversation: string): Confirmation {
  return {
    title: "Leave this conversation?",
    body: `You'll lose access to ${conversation}. Everyone else keeps the conversation.`,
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

/** The line under a person's name: pending, or the one who started it, or nothing. */
export function personLine(
  person: PersonInIt,
  status: "member" | "pending",
): string | undefined {
  if (status === "pending") return NOT_SIGNED_IN;
  return person.creator ? STARTED_IT : undefined;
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

/** The conversation's name as a confirmation says it: its own, else who is in it. */
export function conversationCalled(
  name: string | undefined,
  others: readonly string[],
): string {
  if (name?.trim()) return name.trim();
  if (others.length === 0) return "this conversation";
  if (others.length === 1) return others[0] as string;
  return `${others.slice(0, -1).join(", ")} and ${others.at(-1)}`;
}
