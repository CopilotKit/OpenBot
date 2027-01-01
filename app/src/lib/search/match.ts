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

/**
 * The line under a found conversation: its Bot's name, and, where the words were in its first or
 * last message rather than its name, which one and the words in place, as the design's search says
 * "Growth Analyst · Last message · …the pricing launch numbers". The server searches exactly these
 * (the name, the first message and the last), so one of them holds the words or the Bot's name did.
 */
export function matchLine(channel: ChannelSummary, words: string): string {
  const term = searchTerm(words);
  const name = channel.name;
  if (!term) return name;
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
