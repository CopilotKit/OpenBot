import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { BusinessComputerLink } from "@/components/edition/team-features-dialog";
import { IconChevronRight } from "@/components/icons";
import { PageRows } from "@/components/layout/page-shell";
import { TeamCombobox } from "@/components/teams/team-combobox";
import { useTeamsNamed } from "@/components/teams/use-teams";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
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
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { isolationUnavailable } from "@/lib/agents/isolation";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { setCapabilityMutationOptions } from "@/lib/enterprise/mutations";
import type {
  CapabilitySetting,
  EnterpriseOverview,
} from "@/lib/enterprise/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { MISSING_TEAM } from "@/lib/teams/names";
import type { TeamSummary } from "@/lib/teams/queries";
import { queryClient } from "@/query-client";
import { ControlsSection, useEnterpriseWrites } from "./controls-section";
import { PurgeSavedLogins } from "./purge-saved-logins";

/**
 * Admin, Permissions: what people may do, for the whole organization, with the row that opens the
 * overrides for roles and teams. The page's only section, so it has no title of its own.
 */
export function CapabilitiesSection() {
  const [overridesOpen, setOverridesOpen] = useState(false);
  /*
   * Whether this OpenBot gives a Bot a computer of its own at all. Where it doesn't (one shared computer, or an
   * operator who turned isolated Bots off for every organization), "Isolated Bots" can't do anything: the row says
   * why and its switch is off limits, so an admin isn't shown a setting that has no effect.
   */
  const { data: deployment } = useQuery(deploymentCapabilitiesQueryOptions());
  const noIsolation = deployment?.isolatedBots === false;
  // OpenBot Cloud gives each person one computer: the row says so, with where a Bot can have its own.
  const cloud = deployment?.hostedSignIn === true;
  return (
    <ControlsSection>
      {({ data, setCapability, savingCapability }) => {
        const overrideCount = data.capabilities.reduce(
          (count, capability) =>
            count +
            Object.keys(capability.roles).length +
            Object.keys(capability.teams).length +
            Object.keys(capability.groups).length,
          0,
        );
        return (
          <>
            <PageRows>
              {data.capabilities.map((capability) => {
                const effective = capability.organization ?? capability.default;
                const unavailable =
                  noIsolation && capability.capability === "isolatedComputers";
                return (
                  <div key={capability.capability}>
                    <Item size="sm">
                      <ItemContent>
                        <ItemTitle>{capability.title}</ItemTitle>
                        <ItemDescription>
                          {unavailable
                            ? isolationUnavailable(cloud)
                            : effective
                              ? capability.description
                              : "Off for everybody, unless a role or team turns it on."}
                        </ItemDescription>
                        {unavailable && cloud ? (
                          <BusinessComputerLink className="text-xs" />
                        ) : null}
                      </ItemContent>
                      <ItemActions>
                        <Switch
                          aria-label={capability.title}
                          checked={effective && !unavailable}
                          disabled={
                            savingCapability(capability.capability) ||
                            unavailable
                          }
                          onCheckedChange={(checked) =>
                            setCapability(capability.capability, checked)
                          }
                        />
                      </ItemActions>
                    </Item>
                    <Separator />
                    {/* Beside the switch it is about: deleting the saved logins nobody may use. */}
                    {capability.capability === "passwordManager" ? (
                      <>
                        <PurgeSavedLogins />
                        <Separator />
                      </>
                    ) : null}
                  </div>
                );
              })}
              <Item
                render={
                  <button
                    onClick={() => setOverridesOpen(true)}
                    type="button"
                  />
                }
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>Role and team overrides</ItemTitle>
                  <ItemDescription>
                    {overrideCount === 0
                      ? "None. Everybody gets the switches above"
                      : `${overrideCount} set`}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
              <Separator />
              <Item
                render={<Link to="/admin/permissions/describe" />}
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>Describe it in words</ItemTitle>
                  <ItemDescription>
                    Say who may use what, and your model writes the changes.
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </PageRows>
            <OverridesDialog
              data={data}
              onOpenChange={setOverridesOpen}
              open={overridesOpen}
            />
          </>
        );
      }}
    </ControlsSection>
  );
}

type Tri = "inherit" | "on" | "off";

/** Whose switches the dialog is showing: a role's, a team's, or a directory group's. */
type Scope = { kind: "role" | "team" | "group"; id: string; label: string };

const scopeKey = (scope: Scope) => `${scope.kind}:${scope.id}`;

/** What a scope set a permission to, or undefined where it sets nothing. */
function storedAt(
  capability: CapabilitySetting,
  scope: Scope,
): boolean | undefined {
  if (scope.kind === "role")
    return capability.roles[scope.id as "admin" | "member"];
  return (scope.kind === "team" ? capability.teams : capability.groups)[
    scope.id
  ];
}

const SCOPE_HINTS: Record<Scope["kind"], string> = {
  role: "A role's setting replaces the organization switch for everybody with that role.",
  team: "A team can only add. Grant gives the people in it, and in the teams beneath it, the permission even when the organization has it off.",
  group:
    "This rule is for a directory group. You can remove it here. Make new rules for a team.",
};

/**
 * The switches a role or a team sets over the organization's.
 *
 * The teams with rules are listed by name; any other team is found by typing part of its name in the
 * search under the list (the server's search, so an organization with thousands of teams is never
 * read whole), and its id is what a switch is saved under. Two kinds of rule are listed only because they are already there, so that nothing is lost
 * and each can be removed: a directory group's, from before there were teams, and one for a team
 * that has since been deleted. Neither can be given a new permission here.
 */
function OverridesDialog({
  data,
  open,
  onOpenChange,
}: {
  data: EnterpriseOverview;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const setCapability = useMutation(setCapabilityMutationOptions(queryClient));
  const { savingCapability } = useEnterpriseWrites();
  const named = (level: "teams" | "groups") => [
    ...new Set(
      data.capabilities.flatMap((capability) => Object.keys(capability[level])),
    ),
  ];
  // A team chosen from the search to set rules for, before it has any.
  const [picked, setPicked] = useState<TeamSummary | null>(null);
  const withRules = named("teams");
  /*
   * The teams listed are the ones with rules, each read on its own to name it, and the one picked:
   * never the whole organization. Any other team is found by searching for it below.
   */
  const teams = useTeamsNamed([...withRules, ...(picked ? [picked.id] : [])], {
    known: picked ? [picked] : [],
    enabled: open,
  });
  const known = teams.teams ?? [];
  const listed = [
    ...withRules,
    ...(picked && !withRules.includes(picked.id) ? [picked.id] : []),
  ];
  const scopes: Scope[] = [
    { kind: "role", id: "admin", label: "Admins" },
    { kind: "role", id: "member", label: "Members" },
    ...listed.flatMap((id) => {
      const team = known.find((one) => one.id === id);
      return team
        ? [{ kind: "team" as const, id: team.id, label: `Team: ${team.name}` }]
        : [];
    }),
    // Only once the teams are known: until then a team with a rule can't be told from a deleted one.
    ...(teams.teams
      ? withRules
          .filter((id) => !known.some((team) => team.id === id))
          .map((id) => ({ kind: "team" as const, id, label: MISSING_TEAM }))
      : []),
    ...named("groups").map((group) => ({
      kind: "group" as const,
      id: group,
      label: `Group: ${group}`,
    })),
  ];
  const [chosen, setChosen] = useState("role:admin");
  // A scope whose last rule was removed is no longer listed, so the dialog goes back to the first.
  const scope =
    scopes.find((candidate) => scopeKey(candidate) === chosen) ??
    (scopes[0] as Scope);
  /* Whether the scope is listed for the rules it already has, and not to be given new ones. */
  const onlyItsRules =
    scope.kind === "group" ||
    (scope.kind === "team" && !known.some((team) => team.id === scope.id));

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Role and team overrides</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 space-y-4 overflow-y-auto">
          <Select
            onValueChange={(value) => setChosen(String(value))}
            value={scopeKey(scope)}
          >
            {/* As wide as the dialog, as a team is picked on every other screen: the list is as wide
                as its trigger, and a team's name is longer than "Admins". */}
            <SelectTrigger aria-label="Scope" className="w-full">
              <SelectValue>{scope.label}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {scopes.map((candidate) => (
                  // A long name wraps under itself: cut short, two teams could read alike.
                  <SelectItem
                    className="*:first:whitespace-normal"
                    key={scopeKey(candidate)}
                    value={scopeKey(candidate)}
                  >
                    {candidate.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {/* Any other team, found by searching: chosen, its switches are the ones shown below. */}
          <TeamCombobox
            className="w-full"
            label="Choose another team"
            onChange={(team) => {
              if (!team) return;
              setPicked(team);
              setChosen(`team:${team.id}`);
            }}
            placeholder="Choose another team"
            value={null}
          />
          {teams.error ? (
            <p className="text-destructive text-sm" role="alert">
              {loadFailure(
                teams.error,
                "Couldn't load teams. Try again in a moment.",
              )}
            </p>
          ) : null}
          <p className="text-muted-foreground text-xs">
            {scope.kind === "team" && onlyItsRules
              ? "This team no longer exists. You can remove its rules here."
              : SCOPE_HINTS[scope.kind]}
          </p>
          {scope
            ? data.capabilities.map((capability) => {
                const stored = storedAt(capability, scope);
                if (onlyItsRules && stored === undefined) return null;
                const value: Tri =
                  stored === undefined ? "inherit" : stored ? "on" : "off";
                return (
                  <div
                    className="flex items-center justify-between gap-4"
                    key={capability.capability}
                  >
                    <Label>{capability.title}</Label>
                    <Select
                      // Its new value shows at once, and it waits for the server before another.
                      disabled={savingCapability(capability.capability)}
                      onValueChange={(next) =>
                        setCapability.mutate({
                          scopeKind: scope.kind,
                          scopeId: scope.id,
                          capability: capability.capability,
                          allowed: next === "inherit" ? null : next === "on",
                        })
                      }
                      value={value}
                    >
                      <SelectTrigger
                        aria-label={`${capability.title} for ${scope.label}`}
                        className="w-36"
                      >
                        {/* The words the list offers, where the trigger alone would show the value. */}
                        <SelectValue>
                          {value === "inherit"
                            ? "Inherit"
                            : value === "off"
                              ? "Off"
                              : scope.kind === "role"
                                ? "On"
                                : "Grant"}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="inherit">Inherit</SelectItem>
                          <SelectItem value="on">
                            {scope.kind === "role" ? "On" : "Grant"}
                          </SelectItem>
                          {scope.kind === "role" ? (
                            <SelectItem value="off">Off</SelectItem>
                          ) : null}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </div>
                );
              })
            : null}
          {setCapability.error ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(setCapability.error)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={() => onOpenChange(false)} size="sm" type="button">
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
