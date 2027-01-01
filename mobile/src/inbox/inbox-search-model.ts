/**
 * Search in the phone's Inbox, in the new design: the Inbox's bar ends in Search (the design's `panelSearch`), which
 * opens a search over the Inbox's rows, finding a row by its title. These are its rules, free of the app's packages so
 * tests read them.
 *
 * - A row is found by the one rule the web app's search finds a title by (shared/search-words.ts, copied word for word
 *   into ../shared-copy/search-words.ts): what is typed, trimmed and lower-cased, anywhere in the title. The phone keeps
 *   no matcher of its own.
 * - Two characters or more, as the web app's search asks before it lists conversations (../conversation-search.ts):
 *   one matches nearly everything.
 * - What is found is listed where the Inbox lists it: For review (what was saved for Later with it), In progress and
 *   Done today, each in the server's rank.
 * - Choosing a row opens its conversation; a row that has none (an item a Bot raised, an approval asked outside a
 *   conversation) opens in place in the Inbox, as a notification about it opens it.
 */
import { searchable } from "../conversation-search";
import { holdsWords } from "../shared-copy/search-words";
import {
  entriesIn,
  INBOX_TABS,
  type InboxEntry,
  type InboxTab,
} from "./inbox-model";

/** The Search button's name, and what the field says before anything is typed. */
export const SEARCH_INBOX = "Search Inbox";

/** What the search says before two characters are typed, and when nothing matches (the design's search). */
export const SEARCH_WORDS = {
  tooShort: "Type at least two characters.",
  nothing: "No matches. Try another word.",
} as const;

/** The rows of one of the Inbox's tabs that hold what was typed. */
export type InboxFound<T extends InboxEntry = InboxEntry> = {
  tab: InboxTab;
  label: string;
  entries: T[];
};

/**
 * The rows whose title holds what was typed, under the tab each is in, in the Inbox's order: For review (then what was
 * saved for Later), In progress, Done today. Nothing while fewer than two characters are typed; a tab with no match
 * is left out.
 */
export function findInInbox<T extends InboxEntry>(
  entries: readonly T[],
  words: string,
): InboxFound<T>[] {
  if (!searchable(words)) return [];
  return INBOX_TABS.map(({ tab, label }) => ({
    tab,
    label,
    entries: (tab === "review"
      ? [...entriesIn(entries, "review"), ...entriesIn(entries, "later")]
      : entriesIn(entries, tab)
    ).filter((entry) => holdsWords(entry.title, words)),
  })).filter((found) => found.entries.length > 0);
}

/** Where a found row opens: its conversation, under the Bot that holds it, or the Inbox opened on it. */
export type FoundHref =
  | {
      pathname: "/conversation";
      params: { channelId: string; agentId?: string };
    }
  | { pathname: "/approvals"; params: { entryId: string } };

export function foundHref(
  entry: Pick<InboxEntry, "id" | "conversationId" | "bots">,
): FoundHref {
  if (entry.conversationId) {
    const holder = entry.bots?.[0]?.id;
    return {
      pathname: "/conversation",
      params: {
        channelId: entry.conversationId,
        ...(holder ? { agentId: holder } : {}),
      },
    };
  }
  return { pathname: "/approvals", params: { entryId: entry.id } };
}
