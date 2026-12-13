import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { IconChevronRight } from "@/components/icons";
import { noTeamsAtAll, TeamChecklist } from "@/components/teams/team-checklist";
import { useTeamSearch, useTeamsNamed } from "@/components/teams/use-teams";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  changesAnything,
  type ListChange,
  listChange,
} from "@/lib/list-change";
import { failureSaid } from "@/lib/load-failure";
import {
  changeAppTeamGrantsMutationOptions,
  changeSkillTeamGrantsMutationOptions,
} from "@/lib/team-grants/mutations";
import {
  appTeamGrantsQueryOptions,
  skillTeamGrantsQueryOptions,
  type TeamGrants,
} from "@/lib/team-grants/queries";
import { teamName } from "@/lib/teams/names";
import type { TeamSummary } from "@/lib/teams/queries";
import { queryClient } from "@/query-client";

/**
 * The Teams row of an app's page and of a skill's page in Admin, and the dialog it opens.
 *
 * Granting an app or a skill to a team lets the people in that team put it on Bots they own without
 * asking an admin. More than one value, so the row is a summary and a chevron and the teams are
 * ticked in a dialog, the way a Bot's Publish dialog ticks them.
 */

/** How the row sits in the card it is drawn in. */
type Placement = {
  /**
   * Where the divider between this row and its neighbour goes. The row draws it, so nothing is
   * left dangling while the row has no answer yet and draws nothing.
   */
  separator: "before" | "after";
};

/** The Teams row on an app's page. `appId` is the app's id, as the list of apps answers it. */
export function AppTeamGrantsRow({
  appId,
  title,
  ...placement
}: { appId: string; title: string } & Placement) {
  const granted = useQuery(appTeamGrantsQueryOptions(appId));
  const replace = useMutation(changeAppTeamGrantsMutationOptions(queryClient));
  return (
    <TeamGrantsRow
      {...placement}
      granted={granted}
      onOpen={replace.reset}
      onSave={(change, done) =>
        replace.mutate({ appId, change }, { onSuccess: done })
      }
      saveError={replace.error}
      saving={replace.isPending}
      title={title}
    />
  );
}

/** The Teams row on a skill's page. `skillId` is the skill's slug. */
export function SkillTeamGrantsRow({
  skillId,
  title,
  ...placement
}: { skillId: string; title: string } & Placement) {
  const granted = useQuery(skillTeamGrantsQueryOptions(skillId));
  const replace = useMutation(
    changeSkillTeamGrantsMutationOptions(queryClient),
  );
  return (
    <TeamGrantsRow
      {...placement}
      granted={granted}
      onOpen={replace.reset}
      onSave={(change, done) =>
        replace.mutate({ skillId, change }, { onSuccess: done })
      }
      saveError={replace.error}
      saving={replace.isPending}
      title={title}
    />
  );
}

type RowProps = Placement & {
  /** The app or the skill, by the name its page is titled with. */
  title: string;
  granted: {
    isPending: boolean;
    error: Error | null;
    data: TeamGrants | undefined;
  };
  saving: boolean;
  saveError: Error | null;
  /** Called as the dialog opens, so it never opens on the last attempt's error. */
  onOpen: () => void;
  /** Grant it to the teams ticked and take it from the ones unticked, and call `done` once saved. */
  onSave: (change: ListChange<string>, done: () => void) => void;
};

function TeamGrantsRow({
  title,
  granted,
  saving,
  saveError,
  onOpen,
  onSave,
  separator,
}: RowProps) {
  // Only the granted teams are read, each by its id, never the whole organization.
  const teams = useTeamsNamed(granted.data ?? [], {
    enabled: granted.data !== undefined,
  });
  const [open, setOpen] = useState(false);

  // Nothing while either read is open: a row with half its answer would name no team or the wrong ones.
  if (granted.isPending || (teams.isPending && !granted.error)) return null;

  const failed = granted.error ?? teams.error;
  const row =
    failed || !granted.data || !teams.teams ? (
      <Item size="sm">
        <ItemContent>
          <ItemTitle>Teams</ItemTitle>
          <ItemDescription role="alert">
            {failed
              ? failureSaid(failed)
              : "Couldn't load the teams it's given to. Try again in a moment."}
          </ItemDescription>
        </ItemContent>
      </Item>
    ) : (
      <>
        <Item
          render={
            <button
              onClick={() => {
                onOpen();
                setOpen(true);
              }}
              type="button"
            />
          }
          size="sm"
        >
          <ItemContent>
            <ItemTitle>Teams</ItemTitle>
            {/* Every name is read, so the line wraps instead of being cut at two. */}
            <ItemDescription className="line-clamp-none">
              {grantedSummary(granted.data, teams.teams)}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </ItemActions>
        </Item>
        {open ? (
          <TeamGrantsDialog
            error={saveError}
            granted={granted.data}
            onClose={() => setOpen(false)}
            onSave={onSave}
            saving={saving}
            title={title}
          />
        ) : null}
      </>
    );

  return (
    <>
      {separator === "before" ? <Separator /> : null}
      {row}
      {separator === "after" ? <Separator /> : null}
    </>
  );
}

/** The current answer on the row: the teams by name, in the order the server keeps them. */
function grantedSummary(
  granted: TeamGrants,
  teams: readonly TeamSummary[],
): string {
  if (granted.length === 0) return "It isn't given to any team.";
  return granted.map((teamId) => teamName(teams, teamId)).join(", ");
}

/**
 * The organization's teams to tick. Mounted only while open, so each opening starts from what the
 * server holds and not from an abandoned edit.
 */
function TeamGrantsDialog({
  title,
  granted,
  saving,
  error,
  onSave,
  onClose,
}: {
  title: string;
  granted: TeamGrants;
  saving: boolean;
  error: Error | null;
  onSave: (change: ListChange<string>, done: () => void) => void;
  onClose: () => void;
}) {
  /*
   * The teams as the dialog opened on them, kept as they were: a save sends only what was ticked and
   * unticked against these, never the list as read again since, which another admin may have
   * changed (list-change.ts).
   */
  const [opened] = useState<readonly string[]>(() => granted);
  const [chosen, setChosen] = useState<readonly string[]>(() => granted);
  /*
   * The organization's teams from its search, a page at a time, with each granted team the search
   * hasn't reached listed first, and one that is no longer a team listed ticked under what a deleted
   * team is called everywhere, so it can be unticked and taken off on save.
   */
  const search = useTeamSearch();
  const nothingToTick = noTeamsAtAll(search) && granted.length === 0;
  const toggle = (teamId: string) =>
    setChosen((previous) =>
      previous.includes(teamId)
        ? previous.filter((one) => one !== teamId)
        : [...previous, teamId],
    );
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Teams that can use {title}</DialogTitle>
          <DialogDescription>
            People in the teams you tick can put {title} on their Bots without
            asking an admin, starting with its actions that only read. Nobody
            else's Bot in the organization can use it.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          <TeamChecklist
            chosen={chosen}
            label={`Teams that can use ${title}`}
            listGone
            onToggle={toggle}
            search={search}
          />
          {error ? (
            <p className="mt-4 text-destructive text-sm" role="alert">
              {failureSaid(error)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={saving || search.isPending || nothingToTick}
            onClick={() => {
              const change = listChange(opened, chosen);
              if (!changesAnything(change)) return onClose();
              onSave(change, onClose);
            }}
            size="sm"
            type="button"
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
