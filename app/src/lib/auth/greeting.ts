import type { AuthenticatedUser } from "./queries";

/**
 * The first word of the name the person saved: "Sam Julien" is greeted as Sam. Undefined when there
 * is no name to go by (none saved, one still to be asked for, or the email standing in for it):
 * a first name is never guessed from an email.
 */
export function firstName(
  user: AuthenticatedUser | null | undefined,
): string | undefined {
  const name = user?.name?.trim();
  if (!name || user?.needsName || name === user?.email) return undefined;
  return name.split(/\s+/)[0];
}

/** What Home says when nobody's name is known. */
const NO_NAME = "What would you like to work on?";

/**
 * Home's heading: the person by their first name, asked what to work on the first time, welcomed
 * back after that. Kept out of message history.
 */
export function firstConversationGreeting(
  user: AuthenticatedUser | null | undefined,
  noConversations: boolean,
): string {
  const name = firstName(user);
  if (!name) return NO_NAME;
  return noConversations
    ? `Hi ${name}, what would you like to work on?`
    : `Welcome back, ${name}`;
}
