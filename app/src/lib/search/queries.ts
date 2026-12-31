import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { listConversations } from "@/lib/api/generated/conversations/conversations";
import { organizationId } from "@/lib/api/request";
import { artifactListQueryOptions } from "@/lib/artifacts/queries";
import {
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
  channelPageOf,
  isChannelSearchable,
  normalizeChannelSearch,
} from "@/lib/channels/queries";
import { hasUnseenActivity } from "@/lib/channels/unread";
import {
  type DriverFilter,
  driverParam,
  matchesDriver,
} from "@/lib/sidebar-layout/subthread-sections";
import { tasksListQueryOptions } from "@/lib/tasks-list/queries";

/**
 * THE NEW DESIGN'S SEARCH, AS ONE READ: what the search menu asks for, split into what the server
 * narrows and what the browser narrows on the rows the server sent. The menu reads only from here,
 * so moving a filter to the server is a change to this file alone.
 *
 * Served by the server today (listConversations): the words (`q`), one Bot with no words (`botId`),
 * and, where getDeployment says `personalOrder`, who leads (`driver`) and archived (`archived`).
 *
 * Narrowed here, on each page the server sent, until the server takes them (`WAITS_ON_SERVER`):
 * one Bot together with words (the server can't combine `botId` with `q` yet), Unread, For review,
 * Pinned and Shared, and who leads on a server without `personalOrder`. A page can then hold fewer
 * rows than it asked for, so the menu reads the next page while it has fewer than it shows.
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

/** What the person asked the menu for. */
export type SearchCriteria = {
  /** What is typed, as typed. */
  text: string;
  /** Only conversations this Bot takes part in; undefined for every Bot. */
  botId?: string;
  driver: SearchDriver;
  traits: readonly SearchTrait[];
};

export const NO_FILTERS: Omit<SearchCriteria, "text"> = {
  driver: "you",
  traits: [],
};

/** Whether any filter is set: the design hides its commands and Bots then. */
export function isFiltered(criteria: Omit<SearchCriteria, "text">): boolean {
  return (
    criteria.botId !== undefined ||
    criteria.driver !== "you" ||
    criteria.traits.length > 0
  );
}

/**
 * The filters the browser narrows today because the server doesn't yet: the list the server's search
 * work replaces. `bot-with-words` is a Bot chosen while words are typed.
 */
export const WAITS_ON_SERVER = [
  "bot-with-words",
  "unread",
  "review",
  "pinned",
  "shared",
] as const;

/** What the server is asked, from the criteria and what this server serves. */
export type ServerSearch = {
  q?: string;
  match?: "words";
  botId?: string;
  driver?: "person" | "bot";
  archived?: boolean;
};

export function serverSearch(
  criteria: SearchCriteria,
  {
    personalOrder,
    searchWords,
  }: { personalOrder: boolean; searchWords: boolean },
): ServerSearch {
  const words = normalizeChannelSearch(criteria.text);
  const searching = isChannelSearchable(words);
  const driver = personalOrder ? driverParam(criteria.driver) : undefined;
  return {
    ...(searching ? { q: words } : {}),
    // Bots are listed beside conversations, so a Bot's name mustn't bring every one of its chats.
    ...(searching && searchWords ? { match: "words" as const } : {}),
    // The server can't combine a Bot with words yet: narrowed here then.
    ...(criteria.botId && !searching ? { botId: criteria.botId } : {}),
    ...(driver ? { driver } : {}),
    ...(personalOrder
      ? { archived: criteria.traits.includes("archived") }
      : {}),
  };
}

/** What the browser knows beside each row, for the filters it narrows. */
export type SearchContext = {
  /** Conversations with something waiting on the person (the Inbox's For review). */
  forReview: ReadonlySet<string>;
  /** The conversation on screen, which is never unread. */
  openChannelId?: string;
};

/**
 * Whether a row the server sent is one the criteria keep, for the filters the server didn't apply.
 * Rows the server already narrowed pass the same test again, so a row that just changed leaves.
 */
export function keepsRow(
  row: ChannelSummary,
  criteria: SearchCriteria,
  context: SearchContext,
  { personalOrder }: { personalOrder: boolean },
): boolean {
  if (criteria.botId && !row.agentIds.includes(criteria.botId)) return false;
  if (
    !matchesDriver(criteria.driver, {
      id: row.id,
      updatedAt: 0,
      pinned: row.pinned,
      archived: false,
      ...(row.driver ? { driver: row.driver } : {}),
    })
  )
    return false;
  // Archived is the server's to say; a server without personal order has no archive.
  if (personalOrder) {
    const archived = Boolean(row.archivedAt);
    if (archived !== criteria.traits.includes("archived")) return false;
  }
  for (const trait of criteria.traits) {
    if (trait === "unread") {
      if (row.id === context.openChannelId || !hasUnseenActivity(row))
        return false;
    } else if (trait === "review") {
      if (!context.forReview.has(row.id)) return false;
    } else if (trait === "pinned") {
      if (!row.pinned) return false;
    } else if (trait === "shared") {
      if (!row.shared) return false;
    }
  }
  return true;
}

/** How many rows one page of the search asks for. */
export const SEARCH_PAGE = 20;

/**
 * The conversations a search lists, a page at a time, as the server sends them: narrow each page
 * with `keepsRow`. Under the searches' key, so the socket patches these rows as it patches every
 * search, and a reconnect reads them again.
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
            ...(pageParam ? { cursor: pageParam as string } : {}),
          },
          { fallback: "Couldn't search your conversations.", signal },
        ),
      ),
    getNextPageParam: (page: ChannelPage) => page.nextCursor ?? undefined,
    select: (data): ChannelSummary[] =>
      data.pages.flatMap((page) => page.channels),
  });
}

/** Artifacts whose title holds the words: the "Files and artifacts" section. */
export function artifactSearchQueryOptions(text: string) {
  return artifactListQueryOptions({
    view: "all",
    search: normalizeChannelSearch(text),
  });
}

/**
 * The Inbox's For review count and the conversations behind it, from the same read as the Inbox, so
 * the menu's count and the Inbox agree.
 */
export function forReviewQueryOptions() {
  return queryOptions({
    ...tasksListQueryOptions(),
    select: (list) => ({
      count: list.counts.needsYou,
      conversations: new Set(
        list.entries
          .filter((entry) => entry.state === "needs_you")
          .map((entry) => entry.conversationId)
          .filter((id): id is string => id !== null),
      ),
    }),
  });
}
