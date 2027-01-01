import { botTag } from "../shared-copy/mention-words";

/**
 * THE TAGS GO IN THE WORDS, BY ID, as the web's box writes a chip (`botTag`, shared/mention-words.ts): the phone holds
 * its tags over the text, so they lead the message, `[@Knowledge](openbot://bot/<id>) check the pipeline`. The server
 * reads who was tagged from the words (a main chat's hand-off has no other way to say it), and the bubble draws each as
 * its chip. A Bot with no name to hand is left out of the words; it still goes where the scope sends it.
 */
export function withBotTags(
  text: string,
  botIds: readonly string[],
  named: readonly { id: string; name: string }[],
): string {
  const tags = botIds.flatMap((botId) => {
    const bot = named.find((one) => one.id === botId);
    return bot?.name.trim() ? [botTag(bot)] : [];
  });
  return tags.length ? `${tags.join(" ")} ${text}` : text;
}
