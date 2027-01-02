import { type InfiniteData, useInfiniteQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { IconSearch } from "@/components/icons";
import { PageEmpty } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import { grantSummary } from "@/lib/agents/grant-summary";
import {
  type AgentProfile,
  type BotPage,
  botPagesQueryOptions,
} from "@/lib/agents/queries";
import { BOT_SEARCH_MAX, useBotSearch } from "@/lib/agents/search";
import type { ListBotsScope } from "@/lib/api/generated/model";
import { loadFailure } from "@/lib/load-failure";
import { readSettled } from "@/lib/settled-read";
import { cn } from "@/lib/utils";

/**
 * Admin's lists of Bots, a page at a time.
 *
 * Under Admin a list of Bots is every Bot in the organization (listBots `scope=organization`):
 * people's private Bots, and each person's own copy of every Bot OpenBot starts with. In a large
 * organization that is tens of thousands, and these screens read every one of them, a hundred at a
 * time and one after another, before they drew a row. Now they read the first page, by name, and
 * the next when asked (Show more), and a search asks the server, so a Bot past the first page is
 * found by typing its name. The shape is the one Teams and Admin's People have.
 */

/** How many Bots one read brings: the most the API gives (listBots `limit`). */
export const BOT_PAGE = 100;

const BOTS_FAILED = "Couldn't load your Bots. Try again in a moment.";

/** One page of Bots in name order, so each person's copy of one Bot comes together. */
export function botsByName(
  scope: ListBotsScope,
  { hidden = false, search = "" }: { hidden?: boolean; search?: string } = {},
) {
  return botPagesQueryOptions({
    scope,
    hidden,
    search,
    orderBy: "name",
    limit: BOT_PAGE,
  });
}

function every(data: InfiniteData<BotPage> | undefined): AgentProfile[] {
  return data?.pages.flatMap((page) => page.bots) ?? [];
}

/**
 * What a screen can say about all the Bots without reading them all: whether there is any, and,
 * where every one came on the pages read so far (the first, in most organizations), all of them, so
 * a count like "2 of 3 Bots" stays exact. `whole` is null when more Bots are left to read, or when
 * the read failed: a screen then counts only what it knows ("2 Bots").
 */
export type RosterGlance = {
  pending: boolean;
  /** Why the first page couldn't be read, or null. */
  error: Error | null;
  /** Whether the organization has a Bot at all, shown or hidden from this person's list. */
  any: boolean;
  whole: { shown: AgentProfile[]; hidden: AgentProfile[] } | null;
};

export function useRosterGlance(scope: ListBotsScope): RosterGlance {
  const shown = useInfiniteQuery(botsByName(scope));
  const hidden = useInfiniteQuery(botsByName(scope, { hidden: true }));
  const shownBots = every(shown.data);
  const hiddenBots = every(hidden.data);
  const complete =
    shown.isSuccess &&
    hidden.isSuccess &&
    !shown.hasNextPage &&
    !hidden.hasNextPage;
  return {
    pending: !readSettled(shown) || !readSettled(hidden),
    error: shown.error ?? hidden.error,
    any: shownBots.length > 0 || hiddenBots.length > 0,
    whole: complete ? { shown: shownBots, hidden: hiddenBots } : null,
  };
}

/** A grant's reach in a few words: "All Bots", "2 of 3 Bots", or with no total known, "2 Bots". */
export function reachWords(held: number, total: number | null): string {
  if (total !== null) return grantSummary(held, total);
  if (held === 0) return "No Bots";
  return held === 1 ? "1 Bot" : `${held} Bots`;
}

/**
 * A list of Bots a page at a time, by name, with a search above it that asks the server and Show
 * more under it while the server has more. What each row draws is the screen's (`children`), most
 * often `BotRows` or `BotSwitchRows` given `more`.
 *
 * A Bot this person hid from their own list is left off, as listBots leaves it, except where the
 * screen is about something it holds (`holders`): a grant nobody can reach is the one thing a grant
 * screen must not have (lib/agents/grant-roster.ts). Those come first, from the person's hidden
 * Bots, read the same way. A screen about a setting every Bot has lists every hidden Bot
 * (`holders="every"`): those follow the shown ones, and Show more goes on through them.
 */
export function PagedBots({
  scope,
  holders,
  exclude,
  empty,
  children,
  label = "Search Bots",
  className,
}: {
  scope: ListBotsScope;
  /**
   * The Bots holding what this screen is about. A hidden Bot is listed only if it is one of them,
   * or, with `"every"`, every hidden Bot is (a setting each Bot has whether or not it is shown).
   */
  holders?: Iterable<string> | "every";
  /** Bots the screen draws elsewhere, left out here. */
  exclude?: ReadonlySet<string>;
  /** What the list says when there are no Bots at all. */
  empty: ReactNode;
  children: (list: {
    bots: AgentProfile[];
    /** Whether more Bots follow these in name order (`BotRows`' `more`). */
    more: boolean;
  }) => ReactNode;
  /** The search field's name to a screen reader. */
  label?: string;
  /** For the search field, where the list sits somewhere other than under a section's label. */
  className?: string;
}) {
  const { typed, setTyped, query } = useBotSearch();
  const shown = useInfiniteQuery(botsByName(scope, { search: query }));
  const everyHidden = holders === "every";
  const shownDone = shown.isSuccess && !shown.hasNextPage;
  /*
   * The hidden Bots holding a grant are few, and come first with the first page. Every hidden Bot
   * (`"every"`) can be many, so they follow the shown ones: read once the shown ones are all read,
   * and Show more goes on through them.
   */
  const readHidden = holders !== undefined && (!everyHidden || shownDone);
  const hidden = useInfiniteQuery({
    ...botsByName(scope, { hidden: true, search: query }),
    enabled: readHidden,
  });
  const holding = everyHidden ? undefined : new Set<string>(holders ?? []);
  const shownBots = every(shown.data).filter((bot) => !exclude?.has(bot.id));
  const listed = new Set(shownBots.map((bot) => bot.id));
  const hiddenBots = readHidden
    ? every(hidden.data).filter(
        (bot) =>
          (holding === undefined || holding.has(bot.id)) &&
          !exclude?.has(bot.id) &&
          !listed.has(bot.id),
      )
    : [];
  const bots = everyHidden
    ? [...shownBots, ...hiddenBots]
    : [...hiddenBots, ...shownBots];
  const hiddenMore = readHidden && hidden.hasNextPage;
  const more = shown.hasNextPage || hiddenMore;
  // What follows the last Bot drawn: with every hidden one after the shown ones, either list's next.
  const followed = everyHidden ? more : shown.hasNextPage;
  const loadingMore = shown.isFetchingNextPage || hidden.isFetchingNextPage;

  return (
    <>
      {/* Shown once there is a Bot to search, or something typed, as on Teams. */}
      {typed || query || bots.length > 0 || more ? (
        <SearchInput
          aria-label={label}
          className={cn("mt-2", className)}
          maxLength={BOT_SEARCH_MAX}
          onChange={(event) => setTyped(event.target.value)}
          placeholder="Search by name"
          value={typed}
        />
      ) : null}
      {shown.isPending ? null : shown.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(shown.error, BOTS_FAILED)}
        </p>
      ) : bots.length === 0 &&
        (more || (readHidden && hidden.isPending)) ? null : bots.length === 0 &&
        query ? (
        <PageEmpty icon={IconSearch} title="No matches">
          {`No Bot matches "${query}". Clear the search to see them all.`}
        </PageEmpty>
      ) : bots.length === 0 ? (
        empty
      ) : (
        children({ bots, more: followed })
      )}
      {/* The hidden ones couldn't be read: said, so a list without them isn't taken for all. */}
      {readHidden && hidden.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(hidden.error, BOTS_FAILED)}
        </p>
      ) : null}
      {/* Only while the server says there is another page, as on Teams. */}
      {more && !shown.error ? (
        <div className="mt-4">
          <Button
            disabled={loadingMore}
            onClick={() => {
              if (shown.hasNextPage) void shown.fetchNextPage();
              // Every hidden Bot follows the shown ones, so it pages once they are all read.
              if (hiddenMore && (!everyHidden || !shown.hasNextPage))
                void hidden.fetchNextPage();
            }}
            size="sm"
            variant="outline"
          >
            {loadingMore ? "Loading…" : "Show more"}
          </Button>
        </div>
      ) : null}
    </>
  );
}
