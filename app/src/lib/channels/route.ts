import { routeConversationMessage } from "@/lib/api/generated/conversations/conversations";
import { idempotencyKey, organizationId } from "@/lib/api/request";

/**
 * Tell the server which Bot a person chose for a message, so the choice reaches the audit trail
 * (`channel.routed`). The Bot is named (`botId`), so nothing is inferred and no model is called.
 *
 * Only for a choice: `@`, To:, a Bot's own box. A message nobody was named for goes to the default
 * Bot, picked in the app with no request (`pickBotFor` in start.ts); the server's own picking, which
 * asked a model, is no longer called from here.
 */

/**
 * The most of a message `POST .../conversations/route` reads, and a message's opening cut to it.
 *
 * The route refuses anything longer with a 400. The composer has no such limit, so a pasted email
 * thread or log would leave its conversation without its row. Trimmed first, as the route trims,
 * and cut one unit short when the cut would split a character, so the server is not handed half of
 * an emoji.
 */
const ROUTING_TEXT_LIMIT = 10_000;

function routingText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= ROUTING_TEXT_LIMIT) return trimmed;
  const opening = trimmed.slice(0, ROUTING_TEXT_LIMIT);
  const last = opening.charCodeAt(opening.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? opening.slice(0, -1) : opening;
}

export async function routeMessage(
  text: string,
  agentId: string,
): Promise<void> {
  await routeConversationMessage(
    organizationId(),
    { text: routingText(text), botId: agentId },
    { "Idempotency-Key": idempotencyKey() },
    { fallback: "Couldn't record the Bot." },
  );
}
