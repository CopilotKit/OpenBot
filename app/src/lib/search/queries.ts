import { infiniteQueryOptions } from "@tanstack/react-query";
import {
  listConversations,
  searchConversationFiles,
} from "@/lib/api/generated/conversations/conversations";
import type {
  FoundConversationFile,
  ListConversationsParams,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import {
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
  channelPageOf,
  isChannelSearchable,
  normalizeChannelSearch,
} from "@/lib/channels/queries";
import {
  type DriverFilter,
  driverParam,
} from "@/lib/sidebar-layout/subthread-sections";

/**
 * THE NEW DESIGN'S SEARCH, AS ONE READ: what the search menu asks the server for. The menu reads
 * only from here.
 *
 * Every narrowing is the server's (listConversations, where getDeployment says `listFilters`): the
 * words (`q`, with the conversation's own name first), one Bot (`botId`, with words or without), who
 * leads (`driver`), and Unread, For review (`needsInput`), Pinned, Shared and Archived. A server
 * without `listFilters` is sent none of them: the menu offers no filters there, and searches as
 * today's does.
 */

/** Who leads the conversations shown: the person (the design's default), a Bot, or either. */
export type SearchDriver = DriverFilter;

/** The design's "Show only" choices, in its order. */
export const SEARCH_TRAITS = [
  "unread",
  "review",
  "pinned",
  "shared",
  "archived",
] as const;
export type SearchTrait = (typeof SEARCH_TRAITS)[number];

/** What each choice is called, on its chip and in the panel. */
export const TRAIT_LABEL: Record<SearchTrait, string> = {
  unread: "Unread",
  review: "For review",
  pinned: "Pinned",
  shared: "Shared",
  archived: "Archived",
};

/** The filters, without the words. */
export type SearchFilters = {
  /** Only conversations this Bot takes part in; undefined for every Bot. */
  botId?: string;
  driver: SearchDriver;
  /**
   * Set once the person picked who leads. Until then `driver` is the design's default ("you"), which
   * holds only while nothing is typed: words search every leader's conversations, as ChatGPT's and
   * Gmail's search reach past the view they are typed from, and Slack's narrows only by filters the
   * person adds.
   */
  driverPicked?: true;
  traits: readonly SearchTrait[];
};

/** Who leads the conversations shown for these words: none when the design's default gives way. */
export function drivenBy(
  filters: SearchFilters,
  searching: boolean,
): SearchDriver | undefined {
  return searching && !filters.driverPicked ? undefined : filters.driver;
}

export const NO_FILTERS: SearchFilters = { driver: "you", traits: [] };

/** Whether any filter is set: the design hides its commands and Bots then. */
export function isFiltered(filters: SearchFilters): boolean {
  return (
    filters.botId !== undefined ||
    filters.driver !== "you" ||
    filters.traits.length > 0
  );
}

/** What this server serves, from getDeployment. */
export type SearchServes = {
  /** `listFilters`: the filters above. */
  listFilters: boolean;
  /** `personalOrder`: who leads and archived. */
  personalOrder: boolean;
  /** `conversationSearchWords`: words matched against a conversation's own words only. */
  searchWords: boolean;
  /** `subthreadList`: the new design's list of subthreads, which the sidebar lists. */
  subthreadList?: boolean;
  /**
   * `subthreadSearch`: a search (`q`) of everything the sidebar lists, the list of subthreads and the
   * main chats, matched by the sidebar's own titles.
   */
  subthreadSearch?: boolean;
};

/** The listConversations query, without its page, for the words and filters on this server. */
export type ServerSearch = Omit<ListConversationsParams, "limit" | "cursor">;

export function serverSearch(
  text: string,
  filters: SearchFilters,
  serves: SearchServes,
): ServerSearch {
  const words = normalizeChannelSearch(text);
  const searching = isChannelSearchable(words);
  const base: ServerSearch = {
    ...(searching ? { q: words } : {}),
    // Bots are listed beside conversations, so a Bot's name mustn't bring every one of its chats.
    ...(searching && serves.searchWords ? { match: "words" as const } : {}),
  };
  if (!serves.listFilters) return base;
  /*
   * ONE SET FOR THE SIDEBAR AND ITS SEARCH: the sidebar's own list of subthreads (subthreads), and
   * with words a search of it and the main chats above it. FOUND ON STAGING (1.5): search read the
   * old roster, which leaves every subthread and task thread out, so an exact title from the sidebar
   * found nothing. Sent only where the server serves it; an older server is searched as before.
   */
  const sidebar = searching ? serves.subthreadSearch : serves.subthreadList;
  const has = (trait: SearchTrait) => filters.traits.includes(trait);
  /*
   * Before, with words typed, a thread its Bot leads, listed in the sidebar, was not
   * found by its exact title: the design's default "Led by: You" narrowed every search. Words now
   * search every leader; a Led by the person picked still narrows them.
   */
  const leader = drivenBy(filters, searching);
  const driver =
    serves.personalOrder && leader ? driverParam(leader) : undefined;
  // Archived only when asked for; words with no filter find archived ones too, marked as such.
  const archived = has("archived")
    ? true
    : searching && !isFiltered(filters)
      ? undefined
      : false;
  return {
    ...base,
    ...(sidebar === true && serves.personalOrder ? { subthreads: true } : {}),
    ...(searching ? { order: "title-first" as const } : {}),
    ...(filters.botId ? { botId: filters.botId } : {}),
    ...(driver ? { driver } : {}),
    ...(serves.personalOrder && archived !== undefined ? { archived } : {}),
    ...(has("unread") ? { unread: true } : {}),
    ...(has("review") ? { needsInput: true } : {}),
    ...(has("pinned") ? { pinned: true } : {}),
    ...(has("shared") ? { shared: true } : {}),
  };
}

/** How many rows one page of the search asks for. */
export const SEARCH_PAGE = 25;

/**
 * The conversations a search lists, a page at a time. Under the searches' key, so the socket patches
 * these rows as it patches every search, and a reconnect reads them again.
 */
export function conversationSearchQueryOptions(server: ServerSearch) {
  return infiniteQueryOptions({
    queryKey: [...channelKeys.searches(), "menu", server] as const,
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }): Promise<ChannelPage> =>
      channelPageOf(
        await listConversations(
          organizationId(),
          {
            ...server,
            limit: SEARCH_PAGE,
            ...(pageParam ? { cursor: pageParam } : {}),
          },
          { fallback: "Couldn't search your conversations.", signal },
        ),
      ),
    // A continuation we have already followed would add duplicate options with the same id.
    getNextPageParam: (page: ChannelPage, _pages, _previous, requests) =>
      page.nextCursor && !requests.includes(page.nextCursor)
        ? page.nextCursor
        : undefined,
    select: (data): ChannelSummary[] =>
      data.pages.flatMap((page) => page.channels),
  });
}

/** How many files a search lists. */
export const FILES_FOUND = 8;

/**
 * Files and artifacts whose names hold the words, in every conversation the person is in
 * (searchConversationFiles, where getDeployment says `fileSearch`): the "Files and artifacts" section.
 */
export function fileSearchQueryOptions(text: string) {
  const words = normalizeChannelSearch(text);
  return infiniteQueryOptions({
    queryKey: ["conversation-files", "search", words] as const,
    enabled: isChannelSearchable(words),
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }) =>
      searchConversationFiles(
        organizationId(),
        {
          q: words,
          limit: FILES_FOUND,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { fallback: "Couldn't search your files.", signal },
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    select: (data): FoundConversationFile[] =>
      data.pages.flatMap((page) => page.items),
  });
}
