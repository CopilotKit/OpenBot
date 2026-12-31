/**
 * WHAT HOME'S MESSAGE BOX OFFERS BESIDE ITS BOT AND SEND (the design's Home composer: + to attach, @ to tag Bots, the
 * microphone to speak). Free of the app's packages, so tests/home-box.test.ts holds the rules on their own.
 *
 * A message sent from Home is the same message in the picked Bot's main chat, so the box offers only what that send
 * carries:
 * - ATTACH (+), where this OpenBot sends the files held for a message with it (held-files.ts `attachingOffered`).
 *   Without main chats the message goes to the conversation New chat opens, and its files go there with it.
 * - TAG (@), only where the server serves main chats: a tag starts a subthread from the Bot's main chat with the Bots
 *   tagged, with the main chat's words over the box ("New Subthread with ..."). The picked Bot is never a tag, so
 *   picking a Bot that was tagged takes its tag off.
 * - SPEAK (microphone), where the phone can take a spoken message: the same switch as the chat's box.
 *
 * The design keeps @ in the bar while the box is wider than 346 points (its `@container (max-width:346px)` rule, the
 * box being the screen less 16 points a side, 580 at most); narrower, @ moves into the + menu, as the design says
 * options that no longer fit do.
 */
import { canTag } from "../main-chat/send-scope";

/** What the box offers, from what this OpenBot serves. */
export function homeBoxOffers(offer: {
  mainConversations: boolean;
  attaching: boolean;
}): { attach: boolean; tag: boolean } {
  return { attach: offer.attaching, tag: offer.mainConversations };
}

/** The box's width on a screen this wide: 16 points in from each side, and 580 at most. */
export function homeBoxWidth(screenWidth: number): number {
  return Math.min(580, screenWidth - 32);
}

/** Whether @ keeps its own place in the bar, or moves into the + menu. */
export function tagFitsInBar(screenWidth: number): boolean {
  return homeBoxWidth(screenWidth) > 346;
}

/** The Bots tagged, without the picked one: a Bot's own main chat never tags it. */
export function homeTags(
  tagged: readonly string[],
  picked: string | null | undefined,
): string[] {
  if (!picked) return [...tagged];
  return tagged.filter((id) => canTag({ kind: "main", lead: picked }, id));
}
