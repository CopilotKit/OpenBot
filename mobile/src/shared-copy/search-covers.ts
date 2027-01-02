/**
 * Written by scripts/generate-mobile-shared.ts from shared/search-covers.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
import { holdsWords } from "./search-words";

/**
 * WHAT A SEARCH COVERS: the one rule for what every box that searches the person's Bots and conversations finds, in
 * the web app and on the phone. Three kinds, always all three:
 *
 * - a Bot, by its name (the one name rule, ./search-words.ts);
 * - a Bot's main chat, the person's one-to-one chat with it;
 * - a subthread, and every other conversation that isn't a main chat.
 *
 * Drawn in the design's groups and words: the Bots first, then the conversations, main chats and subthreads together
 * in the server's order (the design's search, `results`: "Bots", then "Conversations"). A main chat whose Bot is
 * already listed under Bots opens from that Bot's row, so it is listed once, as the design's search lists it.
 *
 * Read by the web app's search menu, its Explore Bots list at every width, and the phone's Subthreads and Bots tabs
 * (its copy in mobile/src/shared-copy/, written by `bun run mobile:shared`). Each list used to filter a search its own
 * way, and the phone's Subthreads search dropped a Bot's main chat, which a search on the phone had always found.
 * shared/search-covers.test.ts fails a surface that stops reading this rule.
 */

/** Every kind a search covers. A search that leaves one out is a search that lost something. */
export const SEARCH_KINDS = ["bot", "main", "subthread"] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

/** The groups a search's results are drawn in, in the design's order and words. */
export const SEARCH_GROUPS = {
  bots: "Bots",
  conversations: "Conversations",
} as const;

/**
 * What a search box says before anything is typed. `bots` heads a list of Bots (Explore Bots, the Bots tab), where the
 * Bots are what is listed and the conversations come under them; `everything` heads a list of conversations (the
 * phone's Subthreads), where the Bots come first.
 */
export const SEARCH_HINTS = {
  bots: "Search Bots",
  everything: "Search Bots and subthreads",
} as const;

/** What a found conversation is: a Bot's main chat, or a subthread (every conversation that isn't a main chat). */
export function conversationKind(conversation: {
  main?: boolean | null;
}): "main" | "subthread" {
  return conversation.main === true ? "main" : "subthread";
}

/** Whether a Bot is found by the words: its name holds them. Nothing typed finds no Bot. */
export function botFound(bot: { name: string }, words: string): boolean {
  return words.trim() !== "" && holdsWords(bot.name, words);
}

/**
 * What a search shows, group by group: every Bot found, then every conversation found, main chats and subthreads
 * alike, in the order each came. A main chat whose Bot is among the Bots shown is left out of the conversations: it
 * opens from that Bot's row. `botIdsOf` names a conversation's Bots (`botIds` on the phone, `agentIds` on the web).
 */
export function searchResults<
  B extends { id: string },
  C extends { main?: boolean | null },
>(found: {
  bots: readonly B[];
  conversations: readonly C[];
  botIdsOf: (conversation: C) => readonly string[];
}): { bots: B[]; conversations: C[] } {
  const listed = new Set(found.bots.map((bot) => bot.id));
  return {
    bots: [...found.bots],
    conversations: found.conversations.filter(
      (conversation) =>
        conversationKind(conversation) !== "main" ||
        !found.botIdsOf(conversation).some((id) => listed.has(id)),
    ),
  };
}

/** The kinds a search's results hold: what a test reads to say a search covered everything. */
export function kindsShown<C extends { main?: boolean | null }>(results: {
  bots: readonly unknown[];
  conversations: readonly C[];
}): Set<SearchKind> {
  const kinds = new Set<SearchKind>();
  if (results.bots.length) kinds.add("bot");
  for (const conversation of results.conversations)
    kinds.add(conversationKind(conversation));
  return kinds;
}
