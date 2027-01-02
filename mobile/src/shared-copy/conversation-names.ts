/**
 * Written by scripts/generate-mobile-shared.ts from shared/conversation-names.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * WHO SAID, ASKED OR DID IT, WHERE THE SERVER CAN'T NAME THEM: the one place the web app and OpenBot Mobile (a
 * word-for-word copy, mobile/src/shared-copy/conversation-names.ts, written by scripts/generate-mobile-shared.ts) say
 * it. Each app kept its own "Someone who left", "A Bot no longer here" and "Deleted user", and the phone said "Someone
 * who left" for everyone who had left long after the web app named them.
 *
 * The server names everyone a conversation's lines name: the people and Bots in it (listConversationMembers) and those
 * who left it or were taken out (a page's `formerMembers`). So these words are only for what it truly can't name: a
 * deleted account, whose lines stay with no sender (GitHub's ghost, Teams' "Unknown user"), and a server older than
 * `formerMembers`.
 *
 * Imports nothing and draws nothing: each app reads its own names into a map by id.
 */

/** How a person who deleted their account is named wherever something of theirs is shown. */
export const DELETED_USER = "Deleted user";

/** What every deleted person's pseudonym starts with, as the server writes it. */
const PSEUDONYM_PREFIX = "deleted-user:";

/** Whether an id is a deleted person's pseudonym. */
export function isDeletedUser(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith(PSEUDONYM_PREFIX);
}

/** A person the lines name whom the server names nowhere, heading what they said. */
export const SOMEONE_WHO_LEFT = "Someone who left";

/** The same person inside a sentence: "asked by someone who left", "Stopped by someone who left." */
export const SOMEONE_WHO_LEFT_IN_SENTENCE = "someone who left";

/** A Bot the lines name that the server names nowhere. */
export const BOT_NO_LONGER_HERE = "A Bot no longer here";

/** A Bot in the conversation the app has no name for yet. */
export const UNNAMED_BOT = "A Bot";

/** Who the app can name: the reader, and everyone the lines name by id (in it now, and those who left it). */
export type NamedPeople = {
  me: string | undefined;
  people: ReadonlyMap<string, string>;
};

/**
 * Every person the lines can name, by id, from who left the conversation then who is in it now, given in that order: a
 * later one wins, so one who left and came back is named as they are now. Each is their name, else their address, as
 * the server gives them; one with neither is held as "", which the words here say as someone who left. The one rule
 * for the web app's transcript (app/src/lib/groups.ts `namedPeople`) and the phone's (mobile/src/conversation-names.ts):
 * the phone kept its own, which trimmed a name the web app doesn't and left out a person with neither.
 */
export function peopleNamed(
  people: readonly {
    id: string;
    name?: string | null;
    email?: string | null;
  }[],
): Map<string, string> {
  return new Map(
    people.map((person) => [person.id, person.name || person.email || ""]),
  );
}

/**
 * Who sent a person's line, heading it: "You", their name whether still in it or not, "Deleted user" for a line whose
 * sender deleted their account (it has no sender, or a pseudonym), and "Someone who left" only where the server names
 * them nowhere.
 */
export function senderSaid(
  id: string | null | undefined,
  who: NamedPeople,
): string {
  if (id && id === who.me) return "You";
  if (!id || isDeletedUser(id)) return DELETED_USER;
  return who.people.get(id) || SOMEONE_WHO_LEFT;
}

/** Someone inside a sentence ("asked by", "Stopped by", "waiting on"): "you", their name, or "someone who left". */
export function personSaid(
  id: string | null | undefined,
  who: NamedPeople,
): string {
  if (id && id === who.me) return "you";
  return (id && who.people.get(id)) || SOMEONE_WHO_LEFT_IN_SENTENCE;
}
