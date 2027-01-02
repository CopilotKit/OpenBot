import {
  type ConversationOthers,
  untitledLine as serverUntitledLine,
  shownTitle,
  UNTITLED_SUBTHREAD,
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
  others?: ConversationOthers | null;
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
 * What a conversation is called, by the one rule every list reads ({@link sidebarTitle}): its name,
 * else the person's first words, or empty for one nobody has named or used yet, where the caller
 * says what stands in. Never a message anybody else said.
 *
 * Never `name`, which for a one-Bot conversation is its Bot's: a dialog that asked "Delete Personal
 * Assistant?" read as deleting the Bot.
 */
export function conversationTitle(channel: {
  id?: string;
  summary?: string | null;
  opening?: string | null;
  others?: ConversationOthers | null;
}): string {
  const title = sidebarTitle({ ...channel, main: false }, "");
  return title === UNTITLED_SUBTHREAD ? "" : title;
}

/**
 * What a subthread, a group or a shared conversation is called wherever the new design names it:
 * its row in the list (Home's, a Bot's, For review), the heading over it, the question before
 * leaving it. One rule, the phone's rows too (OpenBot Mobile's `listRow`): its name (`summary`,
 * which the server fills with the name given, the sweep's, else its task's or finding's title), else
 * the person's own first words while it is being named, else, for a shared conversation, who else is
 * in it ("Jordan Rivera and you", `othersTitle`), else "New subthread". Never a message
 * anybody else said, and never its Bots' names (`name`), which read as the Bot: a shared
 * conversation was headed "General Assistant, Courier" and its Leave asked about losing "General
 * Assistant".
 *
 * SEEN IN REAL USE: For review titled a row the Bot was waiting in with its question
 * ("I've asked you which day to che..."), beside its siblings called by their task, because the
 * title fell through to the last message.
 */
export function subthreadTitle(channel: {
  id?: string;
  summary?: string | null;
  opening?: string | null;
  others?: ConversationOthers | null;
}): string {
  return sidebarTitle({ ...channel, main: false }, "");
}

/**
 * What the new design calls a conversation in every list, main chats included: the sidebar, its
 * search and a Bot's Activity. The one rule (shared/conversation-title.ts `shownTitle`, which the
 * server's search matches by too): a main chat "Chat with {Bot}", any other its name, else the
 * person's first words (the server's, or the words this page started it with before the server has
 * them), else "New subthread". Never a message.
 */
export function sidebarTitle(
  channel: {
    id?: string;
    main?: boolean | null;
    summary?: string | null;
    opening?: string | null;
    others?: ConversationOthers | null;
  },
  botName: string,
): string {
  return shownTitle(
    channel,
    botName,
    channel.id ? startedOpening(channel.id) : undefined,
  );
}
