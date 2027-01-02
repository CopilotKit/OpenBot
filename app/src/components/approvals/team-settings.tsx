import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import {
  IconChecklist,
  IconChevronRight,
  IconCreditCard,
  IconKey,
  IconLock,
  IconSend,
  IconShare,
  IconSpeakerphone,
  IconTrash,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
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
  type ActionKind,
  type ActionKindPolicy,
  approvalSettingsOptions,
  createTeamApprovalRuleMutationOptions,
  revokeTeamApprovalRuleMutationOptions,
  teamApprovalSettingsMutationOptions,
  updateTeamApprovalRuleMutationOptions,
} from "@/lib/approvals";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useCurrentOrganizationName } from "@/lib/organizations/queries";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { reviewerGuidanceQueryOptions } from "@/lib/reviewer-guidance/queries";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";
import { MODE_LABELS } from "./ask-first-copy";
import {
  HOST_LABELS,
  LabelSelect,
  RuleForm,
  RuleRow,
  useRuleWrites,
} from "./rules";
import { SharedUseRequests } from "./shared-use-requests";

/** The kinds of action Bots ask about by name, in the order members meet them. */
const ACTION_KIND_ROWS: {
  kind: ActionKind;
  title: string;
  icon: typeof IconSend;
}[] = [
  { kind: "sending", title: "Sending to other people", icon: IconSend },
  { kind: "deleting", title: "Deleting", icon: IconTrash },
  { kind: "sharing", title: "Sharing", icon: IconShare },
  {
    kind: "publishing",
    title: "Posting and publishing",
    icon: IconSpeakerphone,
  },
  { kind: "payments", title: "Paying and buying", icon: IconCreditCard },
  {
    kind: "security_settings",
    title: "Security and access settings",
    icon: IconLock,
  },
  {
    kind: "credentials",
    title: "Passwords and sign-in details",
    icon: IconKey,
  },
];

/** What members can do about one kind of action. Open unless the admin closes it. */
const ACTION_KIND_LABELS: Record<ActionKindPolicy, string> = {
  open: "Members choose",
  ask: "Ask every time",
  hand_off: "Members do it themselves",
};

/**
 * What every member's Bots must do, set by an administrator: the team-wide controls, the rules that
 * apply to everyone, and requests to use a shared account. Members read the team rules, locked, in
 * Settings → Approvals.
 */
export function TeamApprovalSettings() {
  const inbox = useQuery(approvalSettingsOptions());
  const guidance = useQuery(reviewerGuidanceQueryOptions());
  const team = useMutation(teamApprovalSettingsMutationOptions(queryClient));
  const addTeamRule = useMutation(
    createTeamApprovalRuleMutationOptions(queryClient),
  );
  const changeTeamRule = useMutation(
    updateTeamApprovalRuleMutationOptions(queryClient),
  );
  const revokeTeam = useMutation(
    revokeTeamApprovalRuleMutationOptions(queryClient),
  );
  const rowWrites = useRuleWrites();
  const drawn = useRedesignDrawn();
  const organizationName = useCurrentOrganizationName();
  const error =
    inbox.error ?? team.error ?? changeTeamRule.error ?? revokeTeam.error;
  if (inbox.isPending && !error) return null;
  const settings = inbox.data?.team;
  const teamRules = inbox.data?.teamRules ?? [];

  return (
    <>
      {error ? (
        <p className="mt-6 text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
      {settings ? (
        // The new design heads the organization's own settings with its name.
        <PageSection
          title={
            drawn && organizationName
              ? organizationName
              : "Organization settings"
          }
        >
          <PageRows>
            {settings.autoModeAvailable === undefined ? null : (
              <>
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle id="auto-mode-available-title">
                      Let members use Auto mode
                    </ItemTitle>
                    <ItemDescription
                      className="line-clamp-none"
                      id="auto-mode-available-description"
                    >
                      In Auto, OpenBot's safety check answers instead of the
                      member for sending, posting, and routine edits. Deleting,
                      sharing, paying, and sign-in details still ask them. Off
                      keeps everyone on Manual.
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Switch
                      aria-describedby="auto-mode-available-description"
                      aria-labelledby="auto-mode-available-title"
                      checked={settings.autoModeAvailable}
                      disabled={team.isPending}
                      onCheckedChange={(autoModeAvailable) =>
                        team.mutate({ autoModeAvailable })
                      }
                    />
                  </ItemActions>
                </Item>
                <Separator />
                {settings.skipApprovalsAvailable === undefined ? null : (
                  <>
                    <Item size="sm">
                      <ItemContent>
                        <ItemTitle id="skip-approvals-available-title">
                          Let members use Skip approvals
                        </ItemTitle>
                        <ItemDescription
                          className="line-clamp-none"
                          id="skip-approvals-available-description"
                        >
                          For one conversation or one Bot, Bots send, post,
                          share, and change things without asking, and nothing
                          checks them first. Deleting, paying, sign-in details,
                          and security settings still ask. Turning this off
                          stops it everywhere right away.
                          {settings.skipApprovalsAvailableSet === false &&
                          !settings.skipApprovalsAvailable
                            ? " It's off until you turn it on."
                            : ""}
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions>
                        <Switch
                          aria-describedby="skip-approvals-available-description"
                          aria-labelledby="skip-approvals-available-title"
                          checked={settings.skipApprovalsAvailable}
                          disabled={team.isPending}
                          onCheckedChange={(skipApprovalsAvailable) =>
                            team.mutate({ skipApprovalsAvailable })
                          }
                        />
                      </ItemActions>
                    </Item>
                    <Separator />
                  </>
                )}
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>Default mode for members</ItemTitle>
                    <ItemDescription className="line-clamp-none">
                      {!settings.autoModeAvailable
                        ? "Members work in Manual while Auto is off."
                        : settings.defaultModeSet === false
                          ? "Members who haven't chosen a mode work in this one. Until you choose, it's OpenBot's default for your plan: Auto, or Manual on an enterprise plan."
                          : "Members who haven't chosen a mode work in this one."}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <LabelSelect
                      disabled={team.isPending || !settings.autoModeAvailable}
                      label="Default mode for members"
                      labels={MODE_LABELS}
                      onChange={(defaultMode) => team.mutate({ defaultMode })}
                      value={
                        settings.autoModeAvailable
                          ? (settings.defaultMode ?? "manual")
                          : "manual"
                      }
                    />
                  </ItemActions>
                </Item>
                <Separator />
              </>
            )}
            <Item size="sm">
              <ItemContent>
                <ItemTitle id="enforce-auto-review-title">
                  Require auto-review for everyone
                </ItemTitle>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-labelledby="enforce-auto-review-title"
                  checked={settings.enforceAutoReview}
                  disabled={team.isPending}
                  onCheckedChange={(enforceAutoReview) =>
                    team.mutate({ enforceAutoReview })
                  }
                />
              </ItemActions>
            </Item>
            <Separator />
            <Item render={<Link to="/admin/approvals/guidance" />} size="sm">
              <ItemContent>
                <ItemTitle>Guidance for auto-review</ItemTitle>
                {guidance.isPending ? (
                  <NotReadYet
                    loading="Loading the guidance"
                    read={guidance}
                    said="Couldn't load the guidance. Try again in a moment."
                    shape="line"
                  />
                ) : (
                  <ItemDescription>
                    {guidance.error
                      ? loadFailure(
                          guidance.error,
                          "Couldn't load the guidance. Try again in a moment.",
                        )
                      : (guidance.data ??
                        "None. Tell the reviewer what your organization needs a person for.")}
                  </ItemDescription>
                )}
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemContent>
                <ItemTitle id="custom-rules-title">
                  Let members set personal rules
                </ItemTitle>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-labelledby="custom-rules-title"
                  checked={settings.customRulesEnabled}
                  disabled={team.isPending}
                  onCheckedChange={(customRulesEnabled) =>
                    team.mutate({ customRulesEnabled })
                  }
                />
              </ItemActions>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemContent>
                <ItemTitle>Commands on members' computers, at most</ItemTitle>
                <ItemDescription>
                  A member's own stricter setting still applies.
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <LabelSelect
                  disabled={team.isPending}
                  label="Commands on members' computers, at most"
                  labels={HOST_LABELS}
                  onChange={(hostCommandsCap) =>
                    team.mutate({ hostCommandsCap })
                  }
                  value={settings.hostCommandsCap}
                />
              </ItemActions>
            </Item>
          </PageRows>
        </PageSection>
      ) : null}
      {settings ? (
        <PageSection
          description="Bots ask before these. With Members choose, a member can allow one once, for a conversation, or always. Ask every time leaves only Allow once and Deny."
          title="Actions that ask first"
        >
          <PageRows>
            {ACTION_KIND_ROWS.map(({ kind, title }, index) => (
              <Fragment key={kind}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{title}</ItemTitle>
                  </ItemContent>
                  <ItemActions>
                    <LabelSelect
                      disabled={team.isPending}
                      label={title}
                      labels={ACTION_KIND_LABELS}
                      onChange={(policy) =>
                        team.mutate({ actionKinds: { [kind]: policy } })
                      }
                      value={settings.actionKinds?.[kind] ?? "open"}
                    />
                  </ItemActions>
                </Item>
              </Fragment>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
      <PageSection
        description="These apply to every member's Bots. Members can't change them."
        title="Organization rules"
      >
        {/* "None" only once the inbox has said so: a read that failed is said above instead. */}
        {inbox.data && teamRules.length === 0 ? (
          <PageEmpty icon={IconChecklist} title="No organization rules">
            Until there is one, Bots follow each person's own rules.
          </PageEmpty>
        ) : null}
        <PageRows>
          {teamRules.map((rule) => (
            <Fragment key={rule.id}>
              <RuleRow
                {...rowWrites(rule.id)}
                onChange={(behaviour) =>
                  changeTeamRule.mutate({ id: rule.id, behaviour })
                }
                onRevoke={() => revokeTeam.mutate(rule.id)}
                rule={rule}
                team
              />
              <Separator />
            </Fragment>
          ))}
          <Item render={<Link to="/admin/approvals/describe" />} size="sm">
            <ItemContent>
              <ItemTitle>Describe it in words</ItemTitle>
              <ItemDescription>
                Say what Bots should do, and your model writes the rules.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <IconChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          </Item>
          <Separator />
          <RuleForm label="Add an organization rule" save={addTeamRule} />
          {drawn ? (
            // The new design ends the organization's rules with where to try them on an action.
            <>
              <Separator />
              <Item
                data-row="what-if"
                render={<Link to="/admin/what-if" />}
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>What would happen</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
            </>
          ) : null}
        </PageRows>
      </PageSection>
      <SharedUseRequests />
      {drawn ? (
        // The new design ends with where each connector action's limits are set: Connectors.
        <PageSection title="Connector actions">
          <PageRows>
            <Item
              data-row="manage-restrictions"
              render={<Link to="/admin/plugins" />}
              size="sm"
            >
              <ItemContent>
                <ItemTitle>Manage restrictions</ItemTitle>
                <ItemDescription>
                  Set limits on individual actions.
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </ItemActions>
            </Item>
          </PageRows>
        </PageSection>
      ) : null}
    </>
  );
}
