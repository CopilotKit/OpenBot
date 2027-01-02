import { untitledLine } from "./shared-copy/conversation-title";

/**
 * What a conversation is called on the phone, as the web app's sidebar calls it
 * (app/src/lib/channels/label.ts `conversationTitle`): its `summary` once it has been named — the
 * name its owner gave it in Rename, or the words OpenBot wrote — and until then its first words
 * (`opening`), or its last message where nobody spoke first. Empty for one nobody has used.
 *
 * Never the conversation's `name` alone: that field is the Bots' names OpenBot gave it from its
 * Bots, so a renamed group read on the phone as its members ("Ada, Grace") where the web app read
 * as its group name. The Bots are already said on the row's own line; this is the conversation's
 * title under them.
 */
export function conversationTitle(channel: {
  summary?: string | null;
  opening?: string | null;
  lastMessage?: string | null;
}): string {
  return channel.summary?.trim() || untitledLine(channel) || "";
}
