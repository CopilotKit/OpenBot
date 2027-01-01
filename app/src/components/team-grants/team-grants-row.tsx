import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { IconChevronRight } from "@/components/icons";
import {
  asksFirst,
  BotsLoseAccess,
  useBotsLoseAccess,
} from "@/components/plugins/bots-lose-access";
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
  useOffersAppsNarrowingPreview,
  useOffersAppsNarrowingPreviewFirstTeams,
  useOffersSkillsNarrowingPreview,
} from "@/lib/deployment/queries";
import {
  type AppsNarrowingChange,
  appsNarrowingPreviewQueryOptions,
} from "@/lib/enterprise/queries";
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
 * ticked in a dialog, the way a Bot's Publish dialog ticks them. Taking teams off either takes it off
 * the Bots only those teams let their owners give it to, so a save that does asks first how many.
 * So does giving a connector its first teams: open to every owner before, it comes off the Bots of
 * owners in none of them.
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
  const offers = useOffersAppsNarrowingPreview();
  const offersFirstTeams = useOffersAppsNarrowingPreviewFirstTeams();
  return (
    <TeamGrantsRow
      {...placement}
      granted={granted}
      kind="app"
      offers={offers}
      offersFirstTeams={offersFirstTeams}
      narrowing={(change) =>
        // Its first teams, given to a connector no team had: the teams added alone.
        change.remove.length === 0
          ? { app: appId, addTeams: change.add }
          : {
              app: appId,
              removeTeams: change.remove,
              ...(change.add.length > 0 ? { addTeams: change.add } : {}),
            }
      }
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
  const offers = useOffersSkillsNarrowingPreview();
  return (
    <TeamGrantsRow
      {...placement}
      granted={granted}
      kind="skill"
      offers={offers}
      // A skill no team had is only its author's and admins' to give, and both keep it: its first
      // teams take it from nobody.
      offersFirstTeams={false}
      narrowing={(change) => ({
        skill: skillId,
        removeTeams: change.remove,
        ...(change.add.length > 0 ? { addTeams: change.add } : {}),
      })}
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
  /** Whether it's a connector or a skill: what the dialogs say a team can do with it. */
  kind: TeamGrantKind;
  /**
   * The change as the count of who loses it reads it. Taking teams off a connector or a skill takes
   * it off the Bots only those teams let their owners give it to, and a save that takes teams off
   * asks first where the server says who (`ConfirmTeamsOff`).
   */
  narrowing: (change: ListChange<string>) => AppsNarrowingChange;
  /** Whether the server says that count for this kind: undefined while that is on its way. */
  offers: boolean | undefined;
  /**
   * Whether it says it for the first teams given to one no team had, which was open to every owner
   * and is kept to those teams' people after: undefined while that is on its way.
   */
  offersFirstTeams: boolean | undefined;
};

/** A connector or a skill. */
type TeamGrantKind = "app" | "skill";

function TeamGrantsRow({
  title,
  granted,
  saving,
  saveError,
  onOpen,
  onSave,
  kind,
  narrowing,
  offers,
  offersFirstTeams,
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
            kind={kind}
            narrowing={narrowing}
            offers={offers}
            offersFirstTeams={offersFirstTeams}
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
  kind,
  narrowing,
  offers,
  offersFirstTeams,
  onClose,
}: {
  title: string;
  granted: TeamGrants;
  saving: boolean;
  error: Error | null;
  onSave: (change: ListChange<string>, done: () => void) => void;
  kind: TeamGrantKind;
  narrowing: (change: ListChange<string>) => AppsNarrowingChange;
  offers: boolean | undefined;
  offersFirstTeams: boolean | undefined;
  onClose: () => void;
}) {
  // A save that takes teams off, waiting on the admin to see who loses it (`ConfirmTeamsOff`).
  const [confirming, setConfirming] = useState<ListChange<string> | null>(null);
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
  /*
   * Its first teams, given to one no team had: open to every owner before, kept to those teams'
   * people after, so it comes off the Bots of owners in none of them.
   */
  const firstTeams = (change: ListChange<string>) =>
    opened.length === 0 && change.remove.length === 0 && change.add.length > 0;
  if (confirming)
    return (
      <Dialog onOpenChange={(next) => !next && onClose()} open>
        <DialogContent>
          <ConfirmTeamsOff
            change={confirming}
            error={error}
            kind={kind}
            narrowing={narrowing(confirming)}
            offers={firstTeams(confirming) ? offersFirstTeams : offers}
            first={firstTeams(confirming)}
            onBack={() => setConfirming(null)}
            onSave={() => onSave(confirming, onClose)}
            saving={saving}
            title={title}
          />
        </DialogContent>
      </Dialog>
    );
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Teams that can use {title}</DialogTitle>
          <DialogDescription>
            {kind === "app"
              ? `People in the teams you tick can put ${title} on their Bots without asking an admin, starting with its actions that only read.`
              : `People in the teams you tick can put ${title} on their Bots without asking an admin.`}{" "}
            Nobody else's Bot in the organization can use it.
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
              // Taking teams off asks first where the server says who loses it.
              // While the capability is on its way it asks too, and that step's Save waits.
              if (asksFirst(offers) && change.remove.length > 0)
                return setConfirming(change);
              // So does giving it its first teams, where the server says who loses it.
              if (asksFirst(offersFirstTeams) && firstTeams(change))
                return setConfirming(change);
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

/**
 * The step a save that takes teams off a connector or a skill goes through first: how many Bots lose
 * it, as every narrowing says it (`BotsLoseAccess`). Save waits for the count. Back returns to the
 * teams as ticked. Mounted only while shown, so the count is asked afresh each time.
 */
function ConfirmTeamsOff({
  title,
  change,
  kind,
  narrowing,
  offers,
  first,
  saving,
  error,
  onBack,
  onSave,
}: {
  title: string;
  change: ListChange<string>;
  kind: TeamGrantKind;
  narrowing: AppsNarrowingChange;
  offers: boolean | undefined;
  /** Its first teams, given to one no team had, rather than teams taken off. */
  first: boolean;
  saving: boolean;
  error: Error | null;
  onBack: () => void;
  onSave: () => void;
}) {
  const loss = useBotsLoseAccess(
    offers,
    appsNarrowingPreviewQueryOptions(narrowing),
  );
  const teams = first ? change.add.length : change.remove.length;
  const someTeams = teams === 1 ? "a team" : `${teams} teams`;
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {first
            ? `Give ${title} to ${someTeams}?`
            : `Take ${title} off ${someTeams}?`}
        </DialogTitle>
        <DialogDescription>
          {first
            ? "Nobody else's Bot in the organization can use it."
            : kind === "app"
              ? `People in the teams you unticked can no longer put ${title} on their Bots without asking an admin.`
              : `People in the teams you unticked can no longer put ${title} on their Bots.`}
        </DialogDescription>
      </DialogHeader>
      {loss.takesAway || error ? (
        <DialogBody className="mt-4 flex flex-col gap-3 overflow-y-auto">
          <BotsLoseAccess
            failedNoun={kind === "app" ? "connectors" : "skills"}
            loss={loss}
            notBack={
              first
                ? "Letting Bot owners give it again won't give it back."
                : "Giving it to those teams again won't give it back."
            }
          />
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(error)}
            </p>
          ) : null}
        </DialogBody>
      ) : null}
      <DialogFooter className="mt-4">
        <Button onClick={onBack} size="sm" type="button" variant="outline">
          Back
        </Button>
        <Button
          disabled={saving || loss.waiting}
          onClick={onSave}
          size="sm"
          type="button"
        >
          {saving ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </>
  );
}
