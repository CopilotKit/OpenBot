import { ClientError } from "@/lib/client";

/**
 * Why a refused step on an app is an admin's, as the refusal names it (the problem's `restrictedBy`,
 * the same reasons an app's `restrictedBy` gives): undefined for any other refusal, and for one from
 * an OpenBot that doesn't say. The refusal's own sentence and code are unchanged by it; it says only
 * that an admin takes the step, so a screen can name who they are beside the sentence.
 */
export function restrictedByOf(error: unknown): string | undefined {
  if (!(error instanceof ClientError)) return undefined;
  const reason = error.body?.restrictedBy;
  return typeof reason === "string" && reason.trim() ? reason : undefined;
}

/**
 * A Bot nobody owns, such as the one an organization shares with everybody in it, said the one way
 * everywhere a person reads it: the card in a conversation, the Bot's Apps page, the Bots list.
 * Only an admin gives it apps, because whatever it is given reaches everybody who uses it.
 */
export const SHARED_BOT_APPS =
  "This is a shared Bot. Connectors given to it reach everyone who uses it, so an admin gives them.";

/** After {@link SHARED_BOT_APPS}, where the way on is the person's own Bot. */
export const YOUR_OWN_BOT_INSTEAD = "Add it to your own Bot instead.";

/** Whose a Bot is, as the Bots list and the Bot's page say it: a Bot nobody owns is everybody's. */
export const SHARED_BOT_LINE = "Shared with everyone in the organization";
