/**
 * WHERE A CONVERSATION'S BACK GOES FOR THIS PERSON on the phone (the one rule, ../shared-copy/way-back.ts, the web
 * app's too), from their own Bots: the Bot it names, or null where none of its Bots is theirs (the bar's own back then
 * goes where they came from, and no row names or opens a Bot). Undefined while their Bots are read.
 */
import type { Conversation } from "../api/generated/model";
import { wayBack } from "../shared-copy/way-back";

export function backBotOf(
  conversation: Pick<Conversation, "botIds">,
  bots: readonly { id: string; name: string }[] | undefined,
): { id: string; name: string } | null | undefined {
  const back = wayBack(
    conversation.botIds,
    bots?.map((bot) => bot.id),
  );
  if (back.kind === "reading") return undefined;
  if (back.kind === "came-from") return null;
  const bot = bots?.find((one) => one.id === back.botId);
  return bot ? { id: bot.id, name: bot.name } : null;
}
