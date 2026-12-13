import {
  type UseInfiniteQueryResult,
  useInfiniteQuery,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { BOT_SEARCH_REST_MS } from "@/lib/agents/search";
import {
  CHANNEL_SEARCH_PAGE,
  type ChannelSummary,
  channelSearchInfiniteQueryOptions,
  isChannelSearchable,
  normalizeChannelSearch,
} from "@/lib/channels/queries";
import { useConversationSearchWords } from "@/lib/deployment/queries";

/**
 * The conversations a Bots search finds, beside the Bots it finds: the Bots panel's search box and
 * the Bots page's.
 *
 * One box, the Bots first and then the conversations, as ChatGPT, Gemini Enterprise and Microsoft
 * Teams put a search's kinds of result in groups of their own. A conversation is found by its own
 * words (`match: "words"`), never because a Bot in it has the name searched for, as Slack's message
 * results never come from a channel's name: a Bot's name would otherwise bring every conversation
 * with it. Only the person's own conversations, as the server's conversation search always is.
 *
 * Only where the server says `conversationSearchWords`; elsewhere `searching` is false, nothing is
 * asked, and the search finds Bots alone. Asked once typing has rested, as the Bots are, and only
 * for two characters or more (`isChannelSearchable`).
 */
export type BotsConversationSearch = {
  /** Whether the conversations are searched at all: offered, and the box holds enough to search. */
  searching: boolean;
  /** The search as it was when typing last rested, normalised: what was asked, and what a snippet shows. */
  term: string;
  /** Whether that is still what is in the box. Until it is, the answer is for other words. */
  settled: boolean;
  results: UseInfiniteQueryResult<ChannelSummary[], Error>;
};

/** The query a Bots search asks: a page of the server's search, by the conversations' own words. */
export function botsConversationSearchOptions(term: string) {
  return channelSearchInfiniteQueryOptions(term, CHANNEL_SEARCH_PAGE, {
    match: "words",
  });
}

export function useBotsConversationSearch(
  typed: string,
): BotsConversationSearch {
  const offered = useConversationSearchWords();
  const [rested, setRested] = useState(typed);
  useEffect(() => {
    const timer = setTimeout(() => setRested(typed), BOT_SEARCH_REST_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const now = normalizeChannelSearch(typed);
  const term = normalizeChannelSearch(rested);
  const searching = offered && isChannelSearchable(now);
  const results = useInfiniteQuery({
    ...botsConversationSearchOptions(term),
    enabled: searching && isChannelSearchable(term),
  });
  return { searching, term, settled: term === now, results };
}
