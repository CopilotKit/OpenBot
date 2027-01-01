import {
  untitledLine as serverUntitledLine,
  shownTitle,
} from "@openbot/shared/conversation-title";
import { openingOf } from "@/lib/voice/cut";
import { startedOpening } from "./started-openings";

/**
 * What a conversation is called before it has a name: the server's line for it
 * (shared/conversation-title.ts), and until that reaches this page, the words this page started it
 * with (`started-openings.ts`), never a bare "New conversation" for a conversation already begun.
 */
export function untitledLine(channel: {
  id?: string;
  opening?: string | null;
  lastMessage?: string | null;
}): string | undefined {
  return (
    serverUntitledLine(channel) ??
    (channel.id ? startedOpening(channel.id) : undefined)
  );
}

/**
 * How a conversation is named in a picker: its Bot and, once it has one, its title.
 *
 * The name alone is the Bot's for every one-Bot conversation, so a list of "General Assistant"
 * twelve times gave no way to choose. The title is what the sidebar shows: the summary once the
 * conversation has been named, its {@link untitledLine} until then.
 *
 * The cut drops a trailing half character rather than keeping it, because `slice` counts UTF-16 code
 * units and an emoji is two of them: a title cut between the halves renders a replacement character
 * where the character should be.
 */
export function conversationLabel(channel: {
  id?: string;
  name: string;
  summary?: string | null;
  opening?: string | null;
  lastMessage?: string | null;
}): string {
  const title = conversationTitle(channel);
  return title ? `${channel.name}: ${openingOf(title, 60)}` : channel.name;
}

/**
 * The Bots in a conversation, by name, as a search result names them: each Bot's name as the
 * person's list of Bots has it now, or the name OpenBot gave the conversation from its Bots where a
 * Bot is not on that list (not read yet, or no longer theirs to see).
 */
export function conversationBotNames(
  channel: { agentIds: readonly string[]; name: string },
  bots: readonly { id: string; name: string }[] | undefined,
): string {
  const names = channel.agentIds.map(
    (id) => bots?.find((bot) => bot.id === id)?.name,
  );
  return names.length > 0 && names.every(Boolean)
    ? names.join(", ")
    : channel.name;
}

/**
 * What a conversation is called, as the sidebar shows it: its summary once it has been named, its
 * {@link untitledLine} until then, or empty for one nobody has used yet.
 *
 * Never `name`, which for a one-Bot conversation is its Bot's: a dialog that asked "Delete Personal
 * Assistant?" read as deleting the Bot.
 */
export function conversationTitle(channel: {
  id?: string;
  summary?: string | null;
  opening?: string | null;
  lastMessage?: string | null;
}): string {
  return (channel.summary || untitledLine(channel) || "").trim();
}

/**
 * What a subthread, a group or a shared conversation is called wherever the new design names it:
 * its row in the list, the heading over it, the question before leaving it. Its title, or "New
 * subthread" for one nobody has named or used yet, and never its Bots' names (`name`), which read as
 * the Bot: a shared conversation was headed "General Assistant, Courier" and its Leave asked about
 * losing "General Assistant".
 */
export function subthreadTitle(channel: {
  id?: string;
  summary?: string | null;
  opening?: string | null;
  lastMessage?: string | null;
}): string {
  return shownTitle({ ...channel, main: false }, "", (line) =>
    untitledLine({ ...line, id: channel.id }),
  );
}

/**
 * What the new design's sidebar calls a conversation, main chats included ("Chat with {Bot}"), and
 * so what its search shows: the one rule (shared/conversation-title.ts `shownTitle`), which the
 * server's search matches by too.
 */
export function sidebarTitle(
  channel: {
    id?: string;
    main?: boolean | null;
    summary?: string | null;
    opening?: string | null;
    lastMessage?: string | null;
  },
  botName: string,
): string {
  return shownTitle(channel, botName, (line) =>
    untitledLine({ ...line, id: channel.id }),
  );
}
