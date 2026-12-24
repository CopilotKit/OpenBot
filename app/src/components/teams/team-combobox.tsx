import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import { useInfiniteQuery, useQueries } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { IconSelector } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { loadFailure } from "@/lib/load-failure";
import { MISSING_TEAM } from "@/lib/teams/names";
import {
  parentVerdict,
  type TeamSummary,
  teamNamedQueryOptions,
  teamPickerPagesQueryOptions,
} from "@/lib/teams/queries";
import { cn } from "@/lib/utils";
import { type TeamSearch, useTeamSearch, useTeamsNamed } from "./use-teams";

/** One choice in the list: a team, or the choice of none (`team` null) where a picker offers one. */
type Choice = { id: string; name: string; team: TeamSummary | null };

const NONE_ID = "";

/**
 * Choosing one team, from an organization of any size: a trigger drawn as a Select's, and a popup
 * with a search box over the teams it offers (Base UI's Combobox with its input in the popup, as
 * shadcn's Combobox draws it). As the person types, the server is asked for the teams whose name
 * holds it, a short page at a time (`useTeamSearch`), and the list shows more as it is scrolled to
 * its end, or on Show more. The team chosen is named on the trigger by its own read
 * (`useTeamsNamed`), so it is named even when it is far past the first page, or gone.
 *
 * `offer` leaves teams out that this picker must not offer (one with a policy already, a team the
 * thing is shared with). `notUnder` leaves out a team and every team under it at any depth, and every
 * team from the company's directory: the teams another may be put under. `none` adds a first choice
 * for no team at all ("None"), chosen as null.
 */
export function TeamCombobox({
  value,
  onChange,
  offer,
  notUnder,
  parents = false,
  none,
  placeholder = "Choose a team",
  label,
  id,
  disabled = false,
  className,
  size = "default",
}: {
  /** The chosen team's id, or null for none. */
  value: string | null;
  onChange: (team: TeamSummary | null) => void;
  offer?: (team: TeamSummary) => boolean;
  /** With `parents`: the team being placed, whose own tree is not offered. */
  notUnder?: string;
  /** Offer only teams another may be put under (`parentVerdict`). */
  parents?: boolean;
  none?: string;
  placeholder?: string;
  /** What the trigger is called to a screen reader, when no label names it. */
  label?: string;
  id?: string;
  disabled?: boolean;
  className?: string;
  size?: "sm" | "default";
}) {
  const [open, setOpen] = useState(false);
  const search = useTeamSearch({ enabled: open });
  const found = search.teams ?? [];
  const chosen = useTeamsNamed(value ? [value] : [], { known: found });
  const tree = useParentRule(found, parents && open, notUnder);
  const offered = found.filter(
    (team) => (offer ? offer(team) : true) && (!parents || tree(team)),
  );

  const current: Choice | null =
    value === null
      ? none
        ? { id: NONE_ID, name: none, team: null }
        : null
      : {
          id: value,
          name: chosenName(chosen.byId.get(value)),
          team: chosen.byId.get(value) ?? null,
        };
  const choices: Choice[] = [
    ...(none && search.search === ""
      ? [{ id: NONE_ID, name: none, team: null }]
      : []),
    ...offered.map((team) => ({ id: team.id, name: team.name, team })),
  ];

  // A page that offers nothing (every team on it has a policy already, say) reads the next by itself.
  const { hasMore, loadingMore, loadMore, isFetching } = search;
  useEffect(() => {
    if (open && offered.length === 0 && hasMore && !loadingMore && !isFetching)
      loadMore();
  }, [open, offered.length, hasMore, loadingMore, isFetching, loadMore]);

  return (
    <Combobox<Choice>
      disabled={disabled}
      filter={null}
      inputValue={search.typed}
      isItemEqualToValue={(item, chosenItem) => item.id === chosenItem.id}
      itemToStringLabel={(item) => item.name}
      items={choices}
      onInputValueChange={(next, details) => {
        // Choosing a team writes its name in the box; that is not a search.
        if (details.reason !== "item-press") search.setTyped(next);
      }}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) search.setTyped("");
      }}
      onValueChange={(choice) => {
        if (choice) onChange(choice.team);
      }}
      open={open}
      value={current}
    >
      <ComboboxPrimitive.Trigger
        aria-label={label}
        // An outline Button, as the model picker's trigger is in a settings field: as wide as its
        // words and never wider than where it is put, where the words give way.
        className={cn(
          "w-fit max-w-full min-w-0 shrink justify-between font-normal",
          className,
        )}
        id={id}
        nativeButton
        render={<Button size={size} type="button" variant="outline" />}
      >
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-left",
            !current && "text-muted-foreground",
          )}
        >
          {current
            ? value !== null && chosen.byId.get(value) === undefined
              ? // The name is on its way: nothing rather than the id.
                ""
              : current.name
            : placeholder}
        </span>
        <IconSelector className="pointer-events-none size-4 shrink-0 text-muted-foreground" />
      </ComboboxPrimitive.Trigger>
      <ComboboxContent
        aria-busy={search.isFetching || undefined}
        className="flex flex-col"
        collisionPadding={16}
      >
        <ComboboxInput
          aria-label="Search teams"
          placeholder="Search teams"
          search
          showTrigger={false}
        />
        <TeamListStatus search={search} />
        <ComboboxEmpty>
          {search.isPending || search.stale || search.error
            ? null
            : search.search
              ? `No teams match “${search.search}”.`
              : "There are no teams to choose."}
        </ComboboxEmpty>
        <ComboboxList
          className="min-h-0 flex-1"
          // The next page as the list is scrolled near its end, by the wheel or by the arrow keys.
          onScroll={(event) => {
            const list = event.currentTarget;
            if (
              search.hasMore &&
              !search.loadingMore &&
              list.scrollTop + list.clientHeight >= list.scrollHeight - 48
            )
              search.loadMore();
          }}
        >
          {(choice: Choice) => (
            <ComboboxItem
              // A long name wraps under itself: cut short, two teams could read alike.
              className="min-h-8 wrap-anywhere"
              key={choice.id || "none"}
              value={choice}
            >
              {choice.name}
            </ComboboxItem>
          )}
        </ComboboxList>
        <MoreTeams auto={false} className="shrink-0 border-t" search={search} />
      </ComboboxContent>
    </Combobox>
  );
}

/**
 * Whether the organization surely has no team another may be put under (a new team when `teamId` is
 * undefined): the first short page of teams is the whole list, and none of it may be a parent. Read
 * from the page a parent picker opens on, so it costs no read of its own. Undefined until known.
 */
export function useNoParentToChoose(teamId?: string): boolean | undefined {
  const first = useInfiniteQuery(teamPickerPagesQueryOptions()).data?.pages[0];
  if (!first) return undefined;
  if (first.nextCursor) return false;
  return !first.teams.some(
    (team) =>
      team.source !== "directory" &&
      team.id !== teamId &&
      (teamId === undefined || team.parentTeamId !== teamId),
  );
}

/** What a team that is chosen is called: its name, or what a deleted team is called everywhere. */
function chosenName(team: TeamSummary | null | undefined): string {
  return team === null ? MISSING_TEAM : (team?.name ?? "");
}

/**
 * A line under the search box while it matters: searching (only once it is slow enough to notice)
 * and why the teams couldn't be read.
 */
export function TeamListStatus({ search }: { search: TeamSearch }) {
  const slow = useAfter(search.isFetching && !search.loadingMore, 300);
  if (search.error && !search.teams)
    return (
      <p className="px-3 py-2 text-destructive text-sm" role="alert">
        {loadFailure(
          search.error,
          "Couldn't load teams. Try again in a moment.",
        )}
      </p>
    );
  return (
    <p aria-live="polite" className="sr-only" role="status">
      {slow
        ? "Searching…"
        : search.teams && !search.stale
          ? `${search.teams.length}${search.hasMore ? " or more" : ""} ${search.teams.length === 1 ? "team" : "teams"} found`
          : ""}
    </p>
  );
}

/**
 * Show more, under a list of teams that has more than it shows: the next page, read when asked for.
 * With `auto`, also by itself once the button scrolls into sight inside the list it ends (where it
 * is out of sight until the person scrolls there); a list that scrolls on its own reads its next page
 * from its scroll instead (`auto` false). Nothing when every team is shown.
 */
export function MoreTeams({
  search,
  className,
  auto = true,
}: {
  search: TeamSearch;
  className?: string;
  auto?: boolean;
}) {
  const end = useRef<HTMLDivElement>(null);
  const { hasMore, loadingMore, loadMore, stale } = search;
  useEffect(() => {
    const node = end.current;
    if (
      !auto ||
      !node ||
      !hasMore ||
      stale ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const watch = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting) && !loadingMore)
        loadMore();
    });
    watch.observe(node);
    return () => watch.disconnect();
  }, [auto, hasMore, loadingMore, loadMore, stale]);
  if (!hasMore) return null;
  return (
    <div className={cn("flex justify-center p-1", className)} ref={end}>
      <Button
        disabled={loadingMore}
        onClick={loadMore}
        // The search box keeps focus, so its list stays open and its keys keep working.
        onMouseDown={(event) => event.preventDefault()}
        size="sm"
        type="button"
        variant="ghost"
      >
        {loadingMore ? "Loading…" : "Show more"}
      </Button>
    </div>
  );
}

/**
 * The rule for the teams another may be put under, for teams a search found: `parentVerdict`, with
 * each team up the line that isn't known yet read on its own (getTeam), a level at a time, until
 * every team found can be answered. A team is left out until it can.
 */
function useParentRule(
  found: readonly TeamSummary[],
  enabled: boolean,
  teamId: string | undefined,
): (team: TeamSummary) => boolean {
  const [wanted, setWanted] = useState<readonly string[]>([]);
  const read = useQueries({
    queries: wanted.map((id) => ({ ...teamNamedQueryOptions(id), enabled })),
  });
  const known = new Map<string, TeamSummary | null>(
    found.map((team) => [team.id, team]),
  );
  wanted.forEach((id, index) => {
    const data = read[index]?.data;
    if (data !== undefined) known.set(id, data);
  });
  const verdicts = new Map(
    found.map((team) => [team.id, parentVerdict(team, teamId, known)]),
  );
  const next = [...new Set([...verdicts.values()])].filter(
    (verdict): verdict is string =>
      typeof verdict === "string" && !wanted.includes(verdict),
  );
  const key = next.sort().join("\n");
  useEffect(() => {
    if (!enabled || key === "") return;
    setWanted((now) => [...new Set([...now, ...key.split("\n")])]);
  }, [enabled, key]);
  return (team) => verdicts.get(team.id) === true;
}

/** Whether `on` has been true for `ms` without a break. */
function useAfter(on: boolean, ms: number): boolean {
  const [after, setAfter] = useState(false);
  useEffect(() => {
    if (!on) {
      setAfter(false);
      return;
    }
    const timer = setTimeout(() => setAfter(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return after;
}
