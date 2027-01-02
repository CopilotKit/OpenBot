import type { ConversationSummary } from "./api/generated/model";
import { UNNAMED_BOT } from "./shared-copy/conversation-names";
import { shownTitle } from "./shared-copy/conversation-title";
import {
  botFound,
  conversationKind,
  SEARCH_GROUPS,
  searchResults,
} from "./shared-copy/search-covers";

/**
 * WHAT A SEARCH ON THE PHONE SHOWS, line by line: the one rule every search keeps (shared/search-covers.ts, copied
 * into ./shared-copy/) drawn as the design's groups. The Bots whose name holds the words, under "Bots"; then every
 * conversation the server found, a Bot's main chat and a subthread alike, under "Conversations", a main chat whose
 * Bot is listed above left out, since it opens from that Bot's row.
 *
 * The Subthreads tab draws all of it (./subthreads/list.tsx). The Bots tab lists its Bots itself, in the person's
 * order, and draws the conversations under them (./personal-order/bots-screen.tsx). It imports nothing the phone has
 * to run, so it can be tested without one.
 */

/** A Bot a search can find: what its row shows. */
export type SearchBot = {
  id: string;
  name: string;
  avatarSeed?: string | null;
  finish?: string | null;
};

export type FoundLine<B extends SearchBot> =
  | { kind: "group"; title: string }
  | { kind: "bot"; bot: B }
  | { kind: "main"; conversation: ConversationSummary }
  | { kind: "subthread"; conversation: ConversationSummary };

/** The Bots a search finds by name, in the order they were given (the person's order, where the caller keeps one). */
export function botsFound<B extends SearchBot>(
  bots: readonly B[],
  words: string,
): B[] {
  return bots.filter((bot) => botFound(bot, words));
}

/**
 * Every line a search shows: each group's heading over its rows, a group with nothing in it left out. `bots` are the
 * Bots found by name (`botsFound`); `conversations` are the server's matches, in its order.
 */
export function foundLines<B extends SearchBot>(
  bots: readonly B[],
  conversations: readonly ConversationSummary[],
): FoundLine<B>[] {
  const shown = searchResults({
    bots,
    conversations,
    botIdsOf: (conversation) => conversation.botIds,
  });
  const lines: FoundLine<B>[] = [];
  if (shown.bots.length) {
    lines.push({ kind: "group", title: SEARCH_GROUPS.bots });
    for (const bot of shown.bots) lines.push({ kind: "bot", bot });
  }
  if (shown.conversations.length) {
    lines.push({ kind: "group", title: SEARCH_GROUPS.conversations });
    for (const conversation of shown.conversations)
      lines.push({ kind: conversationKind(conversation), conversation });
  }
  return lines;
}

/**
 * What a found conversation is called, by the one title rule every list keeps (shared/conversation-title.ts): a main
 * chat "Chat with {Bot}", any other its name, else the person's first words, else "New subthread".
 */
export function foundTitle(
  conversation: ConversationSummary,
  botName: string | undefined,
): string {
  return shownTitle(conversation, botName ?? UNNAMED_BOT);
}

/**
 * The line under a found conversation: the words the server found, in the message it found them in, where it quotes
 * them (`matchedMessage`); else its Bot's name, as the design's search names a result's owner.
 */
export function foundDetail(
  conversation: ConversationSummary,
  botName: string | undefined,
): string {
  return conversation.matchedMessage?.text ?? botName ?? "";
}
