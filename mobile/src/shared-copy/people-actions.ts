/**
 * Written by scripts/generate-mobile-shared.ts from shared/people-actions.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * What a shared conversation's people list offers on each person's row, said once for every app: the web app's
 * people panel (app/src/components/shared-conversation/people-panel.tsx) and OpenBot Mobile's People sheet (its copy,
 * mobile/src/shared-copy/people-actions.ts, written by scripts/generate-mobile-shared.ts). It imports nothing, so the
 * phone's copy is this file word for word.
 *
 * Only what the server would do is offered, as Google Chat offers a space's member actions to its managers only and
 * keeps its last manager in it until they make somebody else a manager
 * (https://support.google.com/chat/answer/11833441). The server's rules (listConversationMembers,
 * removeConversationMember, setConversationOwner):
 * - Only the owner (`creator` in the list) takes somebody else out, somebody who hasn't signed in yet included.
 * - Anybody may leave, except the owner while anybody else is still in it: they make somebody else the owner first.
 * - Only the owner makes somebody else the owner, and only somebody in it (not pending) who can post there: `access`
 *   `read_reply`, or none from a server from before access. Somebody who only reads can't own it.
 *
 * FOUND IN THE PRODUCT (2026-12-31): the phone hid Make owner on a read-only person's row, and the web app offered it,
 * so the web's press ended in the server's refusal. Each app had kept the rule on its own.
 */

/**
 * The people of a group or a shared conversation, in the new design: the options menu's row that opens them and the
 * title of the panel or sheet it opens, in both apps, said once so the row names the screen it opens. The design's
 * words for both (prototype.html's `people` row and its panel title).
 *
 * SEEN IN REAL USE (2 Jan 2027): the row said "People in this group" and opened a panel titled "People in this
 * conversation".
 */
export const PEOPLE_IN_GROUP = "People in this group";

/**
 * What leaving does, as Leave asks it in both apps: naming the conversation, in quotes, by its title (what every list
 * calls it, shared/conversation-title.ts `shownTitle`, never its Bots), else "this conversation". The phone kept its
 * own, which named the conversation without quotes, and by the name OpenBot gave it from its Bots.
 */
export function leaveConversationOutcome(title: string | undefined): string {
  return `You'll lose access to ${title ? `“${title}”` : "this conversation"}. Everyone else keeps the conversation.`;
}

/** A person in a shared conversation, as both apps read them from the member list. */
export type PersonInConversation = {
  id: string;
  /** The owner: `creator` in the member list. */
  owner: boolean;
  /** Added before they signed in (`status: pending`). */
  pending: boolean;
  /** `read_reply` or `read`; absent from a server from before access. */
  access?: string;
};

/** What one person's row may offer the reader. */
export type RowOffers = {
  /** The reader's own row: leaving is allowed now. */
  leave: boolean;
  /** Somebody else's row: the reader may take them out. */
  remove: boolean;
  /** Somebody else's row: the reader may make them the owner. */
  makeOwner: boolean;
};

const NOTHING: RowOffers = { leave: false, remove: false, makeOwner: false };

/** Whether a person's access lets them post: `read_reply`, or none set. Anything else reads as read only. */
export function canPost(access: string | undefined): boolean {
  return access === undefined || access === "read_reply";
}

/**
 * What `person`'s row offers the reader (`me`), from the whole list of people in it. Nothing while the reader isn't
 * known or isn't in the list.
 */
export function rowOffers(
  person: PersonInConversation,
  people: readonly PersonInConversation[],
  me: string | undefined,
): RowOffers {
  const reader = people.find((one) => one.id === me);
  if (me === undefined || !reader) return NOTHING;
  if (person.id === me)
    return {
      ...NOTHING,
      leave: !reader.owner || people.every((one) => one.id === me),
    };
  return {
    leave: false,
    remove: reader.owner,
    makeOwner: reader.owner && !person.pending && canPost(person.access),
  };
}
