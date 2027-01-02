import { holdsWords, searchTerm } from "@openbot/shared/search-words";
import { sidebarTitle } from "@/lib/channels/label";
import type { ChannelSummary } from "@/lib/channels/queries";

/**
 * What the search menu says about each thing it found: a conversation's name and where the words
 * were, and whether the words name a place to go rather than something to find.
 */

/**
 * What the sidebar calls a conversation, so a search shows it by the same title (`sidebarTitle`,
 * which the server's search matches by too): a main chat "Chat with {Bot}", a subthread nobody named
 * "New subthread". `botName` is its Bot's name as the person's list of Bots has it now.
 */
export function conversationTitle(
  channel: ChannelSummary,
  botName: string = channel.name,
): string {
  return sidebarTitle(channel, botName);
}

/** How much of a message is shown around the words: 12 characters before, 80 in all. */
const BEFORE = 12;
const SHOWN = 80;

/** Where the words were, as the line under a found conversation names it. */
const PART: Record<string, string> = {
  opening: "First message",
  last: "Last message",
};

/**
 * The line under a found conversation: its Bot's name, and, where the words were in its first or
 * last message rather than its name, which one and the words in place, as the design's search says
 * "Growth Analyst · Last message · …the pricing launch numbers". The server searches exactly these
 * (the name, the first message and the last), so one of them holds the words or the Bot's name did.
 *
 * THE SERVER'S WORDS WHERE IT SAYS THEM. A server that names the message it found
 * (`matchedMessage`, where getDeployment says `conversationActivityMessageId`) quotes it, and one
 * it found by the name alone quotes nothing. Only an older server's result is guessed here, from
 * the fields it sends. The quote is never the title: the row's title is `conversationTitle`'s.
 */
export function matchLine(
  channel: ChannelSummary,
  words: string,
  serverQuotes = false,
): string {
  const term = searchTerm(words);
  const name = channel.name;
  if (!term) return name;
  const matched = channel.matchedMessage;
  if (matched) {
    const where = PART[matched.part];
    return where
      ? `${name} · ${where} · ${matched.text}`
      : `${name} · ${matched.text}`;
  }
  if (serverQuotes) return name;
  const fields: [string, string | null | undefined][] = [
    ["Title", conversationTitle(channel)],
    ["First message", channel.opening],
    ["Last message", channel.lastMessage],
  ];
  // The one rule every search finds a name by (shared/search-words.ts), the phone's Inbox search too.
  const found = fields.find(([, text]) => holdsWords(text, words));
  if (!found || found[0] === "Title") return name;
  const where = found[0];
  const text = found[1] ?? "";
  const at = text.toLocaleLowerCase().indexOf(term);
  const from = Math.max(0, at - BEFORE);
  const shown = (from ? "…" : "") + text.slice(from, from + SHOWN);
  return `${name} · ${where} · ${shown}`;
}

/**
 * Words that name a place rather than a conversation ("billing", "run usage", "tasks"): the design
 * lists the actions first for them, before any conversation that happens to hold the word.
 */
const PLACE =
  /^(?:global )?(?:computer|billing|settings|connectors?|usage|run usage|payments?|payment methods?|add (?:a )?(?:credit )?card|card|credit card|goals?|tasks?|routines?|approvals?|notifications|proactivity|skills?)$/;

export function namesAPlace(words: string, labels: readonly string[]): boolean {
  const term = searchTerm(words);
  if (!term) return false;
  return (
    PLACE.test(term) ||
    labels.some((label) => label.toLocaleLowerCase() === term)
  );
}

/** The groups a search lists, by what the words matched. */
export type SearchSectionKey =
  | "bots"
  | "actions"
  | "named"
  | "conversations"
  | "files";

/**
 * THE ORDER A SEARCH LISTS WHAT IT FOUND, and so what Enter opens: what is named by the words before
 * what only holds them in its messages.
 *
 * - The Bots the words name come first.
 * - Words that name a place (`namesAPlace`) list the actions next, before every conversation.
 * - Otherwise a conversation whose own title holds the words comes next, then every action whose
 *   name or other words hold them, then the conversations found only by words inside their messages.
 *   A place the words name is never below a conversation that merely mentions them: "brief" opens
 *   Inbox, not a conversation where a Bot wrote "briefly".
 * - The files, then, with nothing typed, the first actions, as the design lists them.
 *
 * Named conversations and the rest are one group where no action stands between them. "More" stays
 * at the end of the conversations, where the next page's rows come in.
 */
export function searchSections<T extends { label: string }>(
  words: string,
  direct: boolean,
  found: {
    bots: readonly T[];
    actions: readonly T[];
    conversations: readonly T[];
    more: readonly T[];
    files: readonly T[];
  },
): { key: SearchSectionKey; results: T[] }[] {
  const typed = searchTerm(words) !== "";
  const named = typed
    ? found.conversations.filter((one) => holdsWords(one.label, words))
    : [];
  const inMessages = found.conversations.filter((one) => !named.includes(one));
  const split = typed && !direct && found.actions.length > 0;
  const sections: { key: SearchSectionKey; results: T[] }[] = !typed
    ? [
        { key: "bots", results: [...found.bots] },
        {
          key: "conversations",
          results: [...found.conversations, ...found.more],
        },
        { key: "files", results: [...found.files] },
        { key: "actions", results: [...found.actions] },
      ]
    : split
      ? [
          { key: "bots", results: [...found.bots] },
          { key: "named", results: named },
          { key: "actions", results: [...found.actions] },
          { key: "conversations", results: [...inMessages, ...found.more] },
          { key: "files", results: [...found.files] },
        ]
      : [
          { key: "bots", results: [...found.bots] },
          { key: "actions", results: [...found.actions] },
          {
            key: "conversations",
            results: [...named, ...inMessages, ...found.more],
          },
          { key: "files", results: [...found.files] },
        ];
  return sections.filter((section) => section.results.length > 0);
}

/** Whether an action's name or its other names hold the words. */
export function actionMatches(
  action: { label: string; aliases?: readonly string[] },
  words: string,
): boolean {
  return (
    holdsWords(action.label, words) ||
    (action.aliases ?? []).some((alias) => holdsWords(alias, words))
  );
}
