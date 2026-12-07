import { useId } from "react";
import { IconSearch } from "@/components/icons";
import { Checkbox } from "@/components/ui/checkbox";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemTitle,
} from "@/components/ui/item";
import { loadFailure } from "@/lib/load-failure";
import { MISSING_TEAM } from "@/lib/teams/names";
import { cn } from "@/lib/utils";
import { MoreTeams, TeamListStatus } from "./team-combobox";
import { type TeamSearch, useTeamsNamed } from "./use-teams";

/** Whether the organization has no team at all to offer: nothing found with nothing typed. */
export function noTeamsAtAll(search: TeamSearch): boolean {
  return search.search === "" && !search.stale && search.teams?.length === 0;
}

/**
 * Teams to tick, from an organization of any size: what a grant, a sharing or an audience names
 * several teams by. The teams come from the server's search a short page at a time
 * (`useTeamSearch`, passed in as `search` so the screen can read it too), with Show more, or the next
 * page by itself as the list is scrolled to its end. Past one page a search box sits above them.
 * With a handful of teams the list reads as it always did: every team, nothing to type.
 *
 * A ticked team is listed first when the search has not reached it yet, named by its own read, so
 * nothing chosen is ever out of sight. With `listGone`, a ticked team deleted since is listed too,
 * ticked, under what a deleted team is called everywhere, so it can be unticked and taken off.
 *
 * `rows` draws each team as a filled row with its tickbox at the end, for a dialog; `compact` as a
 * tickbox and its label, for a form inside one.
 */
export function TeamChecklist({
  search,
  chosen,
  onToggle,
  label,
  variant = "rows",
  listGone = false,
  className,
}: {
  search: TeamSearch;
  /** The ticked teams' ids, in the order they were chosen. */
  chosen: readonly string[];
  onToggle: (teamId: string) => void;
  /** What the list is called to a screen reader: "Teams that can use Gmail". */
  label: string;
  variant?: "rows" | "compact";
  listGone?: boolean;
  className?: string;
}) {
  const id = useId();
  const found = search.teams ?? [];
  const ticked = new Set(chosen);
  const named = useTeamsNamed(chosen, { known: found });
  // The ticked teams the search hasn't brought in, while nothing is typed: first, so none is hidden.
  const ahead =
    search.search === ""
      ? chosen.flatMap((teamId) => {
          if (found.some((team) => team.id === teamId)) return [];
          const team = named.byId.get(teamId);
          if (team) return [{ id: team.id, name: team.name }];
          if (team === null && listGone)
            return [{ id: teamId, name: MISSING_TEAM }];
          return [];
        })
      : [];
  const choices = [
    ...ahead,
    ...found.map((team) => ({ id: team.id, name: team.name })),
  ];

  if (search.isPending && !search.teams) return null;
  if (search.error && !search.teams)
    return (
      <p className="text-destructive text-sm" role="alert">
        {loadFailure(
          search.error,
          "Couldn't load teams. Try again in a moment.",
        )}
      </p>
    );

  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      {search.searchable ? (
        <InputGroup>
          <InputGroupAddon>
            <IconSearch />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="Search teams"
            autoComplete="off"
            onChange={(event) => search.setTyped(event.target.value)}
            placeholder="Search teams"
            spellCheck={false}
            value={search.typed}
          />
        </InputGroup>
      ) : null}
      <TeamListStatus search={search} />
      {choices.length === 0 ? (
        search.stale ? null : (
          <p className="text-muted-foreground text-sm">
            {search.search
              ? `No teams match “${search.search}”.`
              : "There are no teams yet. Create one on the Teams page."}
          </p>
        )
      ) : (
        <fieldset
          aria-busy={search.isFetching || undefined}
          aria-label={label}
          className={cn(
            "m-0 min-w-0 border-0 p-0",
            variant === "rows"
              ? "flex flex-col gap-px"
              : "max-h-48 space-y-2 overflow-y-auto",
          )}
        >
          {choices.map((choice) =>
            variant === "rows" ? (
              // Filled rows: a card-coloured row is invisible against a dialog.
              <Item key={choice.id} size="sm" variant="muted">
                <ItemContent className="min-w-0">
                  {/* A long name wraps under itself: cut short, two teams could read alike. */}
                  <ItemTitle className="line-clamp-none block w-auto [overflow-wrap:anywhere]">
                    {choice.name}
                  </ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Checkbox
                    aria-label={choice.name}
                    checked={ticked.has(choice.id)}
                    onCheckedChange={() => onToggle(choice.id)}
                  />
                </ItemActions>
              </Item>
            ) : (
              // A long name wraps under itself: cut short, two teams could read alike.
              <div className="flex items-start gap-2" key={choice.id}>
                <Checkbox
                  checked={ticked.has(choice.id)}
                  className="mt-0.5"
                  id={`${id}-team-${choice.id}`}
                  onCheckedChange={() => onToggle(choice.id)}
                />
                <label
                  className="min-w-0 break-words text-sm"
                  htmlFor={`${id}-team-${choice.id}`}
                >
                  {choice.name}
                </label>
              </div>
            ),
          )}
          {variant === "compact" ? (
            <MoreTeams className="justify-start p-0" search={search} />
          ) : null}
        </fieldset>
      )}
      {variant === "rows" && choices.length > 0 ? (
        <MoreTeams search={search} />
      ) : null}
      {named.error ? (
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            named.error,
            "Couldn't load teams. Try again in a moment.",
          )}
        </p>
      ) : null}
    </div>
  );
}
