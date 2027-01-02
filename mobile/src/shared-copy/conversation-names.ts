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
 * THE ONE RULE for who a line names, heading it or inside a sentence: the reader; somebody the server names (in it now,
 * or gone from it, `formerMembers`); a deleted account (no id, or a pseudonym); or somebody the server names nowhere.
 * Both words below are read from it, so a heading and a sentence never name one person two ways (a deleted account's
 * line headed "Deleted user" while its Bot's reply said "asked by someone who left").
 */
export type Who =
  | { kind: "me" }
  | { kind: "named"; name: string }
  | { kind: "deleted" }
  | { kind: "unnamed" };

export function whoIs(id: string | null | undefined, who: NamedPeople): Who {
  if (id && id === who.me) return { kind: "me" };
  if (!id || isDeletedUser(id)) return { kind: "deleted" };
  const name = who.people.get(id);
  return name ? { kind: "named", name } : { kind: "unnamed" };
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
  const one = whoIs(id, who);
  if (one.kind === "me") return "You";
  if (one.kind === "named") return one.name;
  return one.kind === "deleted" ? DELETED_USER : SOMEONE_WHO_LEFT;
}

/**
 * Someone inside a sentence ("asked by", "Stopped by", "waiting on"): "you", their name, "Deleted user" (a name, as the
 * server's own sentences say it: "Waiting for Deleted user to allow sharing this reply."), or "someone who left".
 */
export function personSaid(
  id: string | null | undefined,
  who: NamedPeople,
): string {
  const one = whoIs(id, who);
  if (one.kind === "me") return "you";
  if (one.kind === "named") return one.name;
  return one.kind === "deleted" ? DELETED_USER : SOMEONE_WHO_LEFT_IN_SENTENCE;
}

/**
 * WHETHER THE LINES HELD MUST BE READ AGAIN WHOLE: somebody (a person or a Bot) who was in the conversation when they
 * were read is in it no more. A read of only what is new (`after`) answers nothing about the lines before it, so what
 * those lines said of who wrote them stays as it was read: the sender of somebody who since deleted their account, whom
 * a fresh load reads with no sender ("Deleted user"), stayed a name the server no longer gives ("Someone who left"),
 * and the two paths named one person two ways. Whoever left, was taken out or deleted their account, the newest page is
 * read again, so the lines held say what a fresh load says. Once per departure: the next read compares with the
 * members read now.
 */
export function someoneLeft(
  before: Iterable<string>,
  now: Iterable<string>,
): boolean {
  const still = new Set(now);
  for (const id of before) if (!still.has(id)) return true;
  return false;
}
