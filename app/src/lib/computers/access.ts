import { getComputerControl } from "@/lib/api/generated/computers/computers";
import { organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";

/**
 * WHO MAY SEE A BOT'S COMPUTER. An admin, anybody on a public Bot, and its owner; nobody else. A teammate a private
 * Bot is shared with chats with it, and it still works for them, but its screen, terminal, wheel and activity are its
 * owner's signed-in computer, and the server answers every one of those calls, and the live screen and terminal, 404
 * BOT_NOT_FOUND. The rule is the server's (`canUseComputer`); the app never works it out for itself.
 *
 * The Bot read says it up front (`Bot.computerAccess`), so the Computer panel opens nothing for such a person. A server
 * older than that field says it only by the 404, and every view of the computer reads that 404 as this same refusal,
 * never as a computer still starting or a connection to retry.
 */

/** The Bot read says this person may not see its computer. Absent (an older server) or anything else is allowed. */
export function computerRefusedFor(
  bot: { computerAccess?: string } | undefined,
): boolean {
  return bot?.computerAccess === "refused";
}

/** A computer call refused because this person may not reach the Bot's computer: the API's 404 BOT_NOT_FOUND. */
export function isComputerRefusal(error: unknown): boolean {
  return (
    error instanceof ClientError &&
    error.status === 404 &&
    error.code === "BOT_NOT_FOUND"
  );
}

/**
 * Ask the server, over plain HTTP, whether it refuses this person the Bot's computer: for a live socket that closed
 * before it opened, which a browser can't tell from a dropped one. Who has control is the cheapest read under the Bot,
 * and refused the same as the socket. Fails open: a read that did not come back says nothing about the person.
 */
export async function computerRefusedNow(computerId: string): Promise<boolean> {
  try {
    await getComputerControl(organizationId(), computerId);
    return false;
  } catch (error) {
    return isComputerRefusal(error);
  }
}

/** The heading where the Bot's computer is not this person's to see. */
export const COMPUTER_REFUSED_TITLE = "This Bot's computer is private";

/** The sentence under it. */
export const COMPUTER_REFUSED_SAID =
  "Only the Bot's owner and admins can see it. You can still give the Bot work in a conversation.";

/** The same, in one sentence, where a view of the computer has room for only one. */
export const COMPUTER_REFUSED_LINE =
  "Only the Bot's owner and admins can see its computer.";
