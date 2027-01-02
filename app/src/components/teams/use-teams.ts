import {
  keepPreviousData,
  useInfiniteQuery,
  useQueries,
} from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { readSettled } from "@/lib/settled-read";
import {
  type TeamSummary,
  teamNamedQueryOptions,
  teamPickerPagesQueryOptions,
} from "@/lib/teams/queries";

/** How long typing rests before the server is asked: short enough to feel like every keystroke. */
const DEBOUNCE_MS = 150;

/** What a search for a team is sent as: what was typed, without the spaces around it. */
export function teamSearchText(typed: string): string {
  return typed.trim();
}

/**
 * The teams a picker offers as the person types: the server's search (listTeams with `search`), a
 * short page at a time (`TEAMS_OFFERED`), with the next page on `loadMore`. What was found stays on
 * screen while the answer to more typing is on its way (`stale`), so the list never blinks empty
 * between two keys. Nothing is read until `enabled`, so a closed picker costs nothing.
 *
 * `searchable` says whether a search box is worth showing above a list that is always open (a list of
 * teams to tick): the organization has more teams than one page holds, or something is typed. With a
 * handful of teams the list reads as it always did, every team at once and nothing to type.
 */
export function useTeamSearch({ enabled = true }: { enabled?: boolean } = {}) {
  const [typed, setTyped] = useState("");
  const search = teamSearchText(useDebounced(typed, DEBOUNCE_MS));
  const pages = useInfiniteQuery({
    ...teamPickerPagesQueryOptions(search),
    enabled,
    placeholderData: keepPreviousData,
  });
  const first = pages.data?.pages[0];
  const { fetchNextPage } = pages;
  const loadMore = useCallback(
    () => void fetchNextPage({ cancelRefetch: false }),
    [fetchNextPage],
  );
  return {
    typed,
    setTyped,
    /** What was last sent to the server: `typed`, once typing rests. */
    search,
    /** Every team found so far, in the server's order; undefined until the first answer. */
    teams: pages.data?.pages.flatMap((page) => page.teams),
    /** The server's verdict on whether this person may create a team. */
    canCreate: first?.canCreate,
    hasMore: pages.hasNextPage,
    loadMore,
    loadingMore: pages.isFetchingNextPage,
    isPending: !readSettled(pages),
    isFetching: pages.isFetching,
    error: pages.error,
    /** Whether `teams` is the answer to an earlier search, kept while this one's is on its way. */
    stale: pages.isPlaceholderData,
    searchable:
      typed !== "" || search !== "" || Boolean(first?.nextCursor ?? null),
  };
}

export type TeamSearch = ReturnType<typeof useTeamSearch>;

/**
 * The teams some ids name, for a screen that keeps only ids (a grant, a rule, a policy, a parent):
 * each one read on its own (getTeam), never the whole organization. Teams already in hand (`known`,
 * such as what a picker found) are not read again.
 *
 * A team in hand is also kept as that id's read (its `initialData`), so it stays named once it
 * leaves `known`: a team ticked from one search is still named the moment the search changes, with
 * no read to wait for and no moment out of sight.
 *
 * `teams` holds the ids' teams that exist, in no set order, and is undefined until every id is
 * answered, or when one couldn't be read: the same answer a screen once took from the whole list,
 * where a team not found is one deleted since. `byId` says per id: the team, null for one that is
 * gone, or nothing yet.
 */
export function useTeamsNamed(
  ids: readonly string[],
  {
    known = [],
    enabled = true,
  }: { known?: readonly TeamSummary[]; enabled?: boolean } = {},
) {
  const have = new Map(known.map((team) => [team.id, team]));
  const wanted = [...new Set(ids)];
  // Every id keeps its read, so a team in hand stays named after it leaves `known`. One in hand
  // starts from what is in hand and isn't read while it is there.
  const results = useQueries({
    queries: wanted.map((id) => ({
      ...teamNamedQueryOptions(id),
      initialData: have.get(id),
      enabled: enabled && !have.has(id),
    })),
  });
  const byId = new Map<string, TeamSummary | null>();
  const missing: typeof results = [];
  wanted.forEach((id, index) => {
    const team = have.get(id);
    if (team) {
      byId.set(id, team);
      return;
    }
    const result = results[index];
    if (!result) return;
    missing.push(result);
    if (result.data !== undefined) byId.set(id, result.data);
  });
  const error = missing.find((result) => result.error)?.error ?? null;
  const isPending = missing.some((result) => !readSettled(result));
  return {
    teams:
      error || isPending
        ? undefined
        : [...byId.values()].filter((team): team is TeamSummary => !!team),
    byId,
    isPending,
    error,
  };
}

/** `value`, once it has stopped changing for `ms`. */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
