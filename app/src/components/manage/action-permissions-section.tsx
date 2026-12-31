import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import * as React from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  approvalSettingsOptions,
  teamToolPermissionsQueryOptions,
  toolPermissionsQueryOptions,
} from "@/lib/approvals";
import { everyAppToolQueryOptions } from "@/lib/apps/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import {
  actionGroups,
  type GroupLock,
  type GroupState,
} from "@/lib/tool-permissions/groups";
import { switchActionGroupMutationOptions } from "@/lib/tool-permissions/mutations";
import type { ToolPermissionScope } from "@/lib/tool-permissions/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * Action permissions, on a connector's page, above its actions: who the settings here are for, whether
 * the connector is read-only (the admin's page), and one On/Off switch per kind of action the
 * connector has (Reads, Deleting, Sending and so on). Off blocks every action of the kind; On puts
 * each back to its default. Each action's own select below stays for anything finer.
 *
 * Two scopes, fixed by the page: on Admin's connector page an admin sets them for everyone's Bots;
 * on the member's own connector page a person sets them for their own Bots, within what an admin set.
 *
 * Read only is kept apart from each action's own setting: turning it off brings back whatever each
 * action had. Drawn only where the server says whether the connector is read-only
 * (`organizationReadOnly`): an older server has no review to save a switch through either.
 */
export function ActionPermissionsSection({
  appId,
  scope,
  readOnly,
  blockedGroups,
}: {
  appId: string;
  scope: ToolPermissionScope;
  /** Whether the connector is read-only for everybody: its row is the admin's page's alone. */
  readOnly?: boolean;
  /**
   * The kinds turned off for everybody, where the server keeps them (`organizationBlockedGroups`): the
   * admin's switches are then each kind's own setting, covering actions added later too.
   */
  blockedGroups?: readonly string[];
}) {
  const kinds = useActionGroups(appId, scope, blockedGroups);
  return (
    <PageSection title="Action permissions">
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Applies to</ItemTitle>
          </ItemContent>
          <ItemActions>
            <span className="text-muted-foreground text-sm">
              {scope === "organization" ? "Everyone's Bots" : "My Bots"}
            </span>
          </ItemActions>
        </Item>
        {scope === "organization" && readOnly !== undefined ? (
          <>
            <Separator />
            <ReadOnlyRow appId={appId} readOnly={readOnly} />
          </>
        ) : null}
        <GroupRows kinds={kinds} scope={scope} />
      </PageRows>
      {/*
       * What the last switch did, said where the switches are and read out politely. Always drawn, so
       * a screen reader is listening before the first answer arrives.
       */}
      <p
        aria-live="polite"
        className="mt-2 text-muted-foreground text-sm empty:hidden"
        data-group-switch-result
        role="status"
      >
        {kinds.saved}
      </p>
      {kinds.failure ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {kinds.failure}
        </p>
      ) : null}
    </PageSection>
  );
}

/** The connector's Read only for everyone's Bots, and the way to its review. */
function ReadOnlyRow({
  appId,
  readOnly,
}: {
  appId: string;
  readOnly: boolean;
}) {
  return (
    <Item data-read-only={readOnly ? "on" : "off"} size="sm">
      <ItemContent>
        <ItemTitle>{readOnly ? "Read only · On" : "Read only · Off"}</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {readOnly
            ? "New actions are blocked unless confirmed read-only."
            : "Bots can use each action as its own setting allows."}
        </ItemDescription>
      </ItemContent>
      <ItemActions className="flex-wrap justify-end">
        {/* A link that looks like a button: it goes to the review's own screen, so it is a link to assistive technology too. */}
        <Link
          className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
          params={{ key: appId }}
          to="/admin/plugins/$key/read-only"
        >
          {readOnly
            ? "Review turning off read-only"
            : "Review read-only setting"}
        </Link>
      </ItemActions>
    </Item>
  );
}

/**
 * The kinds of action, worked out from the connector's whole catalog (every page of its actions) and
 * the levels set now at this scope, and the switch's save. A person's own page also reads what an
 * admin set for everybody, which holds over theirs, and whether personal rules are on at all.
 */
function useActionGroups(
  appId: string,
  scope: ToolPermissionScope,
  blockedGroups: readonly string[] | undefined,
) {
  const mine = scope === "mine";
  const tools = useQuery(everyAppToolQueryOptions(appId));
  const teamLevels = useQuery(teamToolPermissionsQueryOptions());
  const levels = useQuery({ ...toolPermissionsQueryOptions(), enabled: mine });
  const settings = useQuery({ ...approvalSettingsOptions(), enabled: mine });
  const save = useMutation(switchActionGroupMutationOptions(queryClient));
  const [saved, setSaved] = React.useState("");
  // Which kind's switch is saving: only that one waits, and says so.
  const [saving, setSaving] = React.useState<string | null>(null);
  /*
   * The position a pressed switch moved to, held until the levels read again agree: the save answers
   * before the reads behind it do, and the switch mustn't spring back in between.
   */
  const [wanted, setWanted] = React.useState<{
    group: string;
    on: boolean;
  } | null>(null);

  const reads = mine
    ? [tools, teamLevels, levels, settings]
    : [tools, teamLevels];
  const error = reads.find((read) => read.error)?.error ?? null;
  const ready =
    tools.data !== undefined &&
    teamLevels.data !== undefined &&
    (!mine || (levels.data !== undefined && settings.data !== undefined));
  const groups = ready
    ? actionGroups({
        tools: tools.data ?? [],
        scope,
        levels: levels.data ?? {},
        teamLevels: teamLevels.data ?? {},
        personalRulesOff:
          mine && settings.data?.team?.customRulesEnabled === false,
        ...(blockedGroups === undefined ? {} : { blockedGroups }),
      })
    : [];

  const settled = wanted
    ? groups.find((state) => state.group === wanted.group)?.on === wanted.on
    : false;
  React.useEffect(() => {
    if (settled && saving === null) setWanted(null);
  }, [settled, saving]);

  const flip = (state: GroupState) => {
    // One save at a time: a press while another kind saves is ignored, never queued.
    if (saving !== null || (!state.kind && state.changes.length === 0)) return;
    const turningOn = !state.on;
    setSaved("");
    setSaving(state.group);
    setWanted({ group: state.group, on: turningOn });
    save.mutate(
      {
        scope,
        appId,
        changes: state.changes,
        ...(state.kind
          ? { kind: { group: state.group, blocked: !turningOn } }
          : {}),
      },
      {
        onSuccess: () => setSaved(savedWords(state, turningOn, scope)),
        onError: () => setWanted(null),
        onSettled: () => setSaving(null),
      },
    );
  };

  return {
    groups: groups.map((state) =>
      wanted?.group === state.group ? { ...state, on: wanted.on } : state,
    ),
    pending: !ready && !error,
    loadError: ready ? null : error,
    retry: () => {
      for (const read of reads) if (read.error) void read.refetch();
    },
    flip,
    saving,
    saved,
    failure: save.error ? failureSaid(save.error) : null,
  };
}

type ActionGroupsState = ReturnType<typeof useActionGroups>;

/** What a switch did, in a sentence: the kind, on or off, for whom, and how many actions moved. */
function savedWords(
  state: GroupState,
  turnedOn: boolean,
  scope: ToolPermissionScope,
): string {
  const whose = scope === "organization" ? "everyone's Bots" : "your Bots";
  if (state.kind)
    return turnedOn
      ? `${state.title} is on for ${whose}. Each action follows its own setting.`
      : `${state.title} is off for ${whose}, including actions added later.`;
  const count = state.changes.length;
  const actions = count === 1 ? "1 action" : `${count} actions`;
  if (!turnedOn)
    return `${state.title} is off for ${whose}. ${actions} blocked.`;
  const back =
    scope === "organization" ? "Members choose" : "the usual approval setting";
  return `${state.title} is on for ${whose}. ${actions} back to ${back}.`;
}

/** Why a kind's actions can't be switched here, for the row's line. */
const HELD_WORDS: Record<GroupLock, string> = {
  read_only: "blocked by Read only",
  group_off: "turned off by your admin",
  admin: "set by your admin",
  personal_rules_off: "set by your admin",
};

/** The row's line: how many actions, and the state the switch alone can't say. */
function stateWords(state: GroupState): string {
  const count = state.actions === 1 ? "1 action" : `${state.actions} actions`;
  // The kind's own setting, for everybody: it covers actions the connector adds later as well.
  if (state.kind) {
    const parts = [count];
    if (state.kind.blocked) parts.push("Off");
    else if (state.blocked > 0)
      parts.push(
        state.blocked === state.switchable
          ? "All blocked one by one"
          : `${state.blocked} blocked one by one`,
      );
    if (state.held > 0 && state.heldBy)
      parts.push(`${state.held} ${HELD_WORDS[state.heldBy]}`);
    parts.push("Covers actions added later");
    return parts.join(" · ");
  }
  if (state.switchable === 0)
    return state.heldBy === "personal_rules_off"
      ? `${count} · Your admin turned off personal rules`
      : state.heldBy === "read_only"
        ? `${count} · Blocked by Read only`
        : state.heldBy === "group_off"
          ? `${count} · Turned off by your admin`
          : `${count} · Set by your admin`;
  const parts = [count];
  if (state.blocked === state.switchable) parts.push("All blocked");
  else if (state.blocked > 0)
    parts.push(`Some blocked (${state.blocked} of ${state.switchable})`);
  if (state.held > 0 && state.heldBy)
    parts.push(`${state.held} ${HELD_WORDS[state.heldBy]}`);
  return parts.join(" · ");
}

/** One row per kind the connector has, each with its count, its state and its switch. */
function GroupRows({
  kinds,
  scope,
}: {
  kinds: ActionGroupsState;
  scope: ToolPermissionScope;
}) {
  if (kinds.pending)
    return (
      <>
        <Separator />
        <Item size="sm">
          <ItemContent>
            <ItemDescription role="status">
              Loading kinds of action…
            </ItemDescription>
          </ItemContent>
        </Item>
      </>
    );
  if (kinds.loadError)
    return (
      <>
        <Separator />
        <Item size="sm">
          <ItemContent>
            <ItemDescription className="text-destructive" role="alert">
              {loadFailure(
                kinds.loadError,
                "Couldn't load this connector's actions. Try again.",
              )}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button
              onClick={kinds.retry}
              size="sm"
              type="button"
              variant="outline"
            >
              Retry
            </Button>
          </ItemActions>
        </Item>
      </>
    );
  return kinds.groups.map((state) => {
    const saving = kinds.saving === state.group;
    return (
      <React.Fragment key={state.group}>
        <Separator />
        <Item data-action-group={state.group} size="sm">
          <ItemContent>
            <ItemTitle>{state.title}</ItemTitle>
            <ItemDescription className="line-clamp-none tabular-nums">
              {saving ? "Saving…" : stateWords(state)}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label={
                scope === "organization"
                  ? `${state.title} for everyone's Bots`
                  : `${state.title} for my Bots`
              }
              checked={state.on}
              disabled={!state.kind && state.switchable === 0}
              onCheckedChange={() => kinds.flip(state)}
            />
          </ItemActions>
        </Item>
      </React.Fragment>
    );
  });
}
