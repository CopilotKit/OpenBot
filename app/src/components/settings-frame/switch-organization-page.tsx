import { useQuery } from "@tanstack/react-query";
import { Link, Navigate } from "@tanstack/react-router";
import {
  IconBuilding,
  IconCheck,
  IconChevronRight,
  IconMail,
  IconUserCircle,
  IconUserPlus,
  IconUsersGroup,
} from "@/components/icons";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { organizationLabel } from "@/components/organizations/organization-menu";
import { useSwitchOrganization } from "@/components/organizations/use-switch-organization";
import { Item, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  deploymentCapabilitiesQueryOptions,
  useRedesignAnswer,
} from "@/lib/deployment/queries";
import { embedConfig } from "@/lib/embed/config";
import {
  type OrganizationSummary,
  useCurrentOrganizationName,
  useOrganizationChoices,
} from "@/lib/organizations/queries";
import { InvitationCount } from "./invitation-count";

/**
 * SWITCH ORGANIZATION, in the new design (the design's `organizations` page, under General): on a
 * phone, where there is no rail and so no account menu, the person's organizations, the one they work
 * in ticked and the others a row each that works in it, with the same call the rail's menu makes
 * (`useSwitchOrganization`: the server switches, then home in the other one). Under the current
 * organization's name, Organization settings, Invite members for an owner or an admin of a shared
 * one, and Your invitations with how many wait.
 *
 * Only in the new design, and only where OpenBot lists organizations to switch in: today's design,
 * the personal edition and an embedded OpenBot (its sign-in pinned to one) go back to General.
 */
export function SwitchOrganizationPage() {
  const redesign = useRedesignAnswer();
  const edition = useQuery(deploymentCapabilitiesQueryOptions()).data?.edition;
  const choices = useOrganizationChoices();
  const organizationName = useCurrentOrganizationName();
  const switching = useSwitchOrganization();
  const embedded = embedConfig() !== undefined;

  // Decided on the server's answer, never before it is in (`useRedesignAnswer`).
  if (redesign === undefined && !embedded) return null;
  if (!redesign || embedded || (edition !== undefined && edition !== "team"))
    return <Navigate replace to="/settings" />;

  const current = choices?.organizations.find(
    (one) => one.id === choices.currentId,
  );
  const mayInvite =
    !!current && !current.personal && isOrganizationAdmin(current.role);

  return (
    <PageShell phoneTitle="Switch organization" title="Switch organization">
      {choices ? (
        <PageSection>
          <PageRows>
            {choices.organizations.map((organization) => (
              <OrganizationOption
                current={organization.id === choices.currentId}
                disabled={switching.pending}
                key={organization.id}
                onChoose={() => switching.run(organization.id)}
                organization={organization}
              />
            ))}
          </PageRows>
        </PageSection>
      ) : null}
      <PageSection title={organizationName ?? "Organization"}>
        <PageRows>
          <Item
            data-pref="organization-settings"
            render={(props) => <Link {...props} to="/settings/organization" />}
            size="sm"
          >
            <ItemMedia variant="icon">
              <IconUsersGroup />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Organization settings</ItemTitle>
            </ItemContent>
            <IconChevronRight className="icon-chevron-right" />
          </Item>
          {mayInvite ? (
            <Item
              data-pref="invite"
              render={(props) => (
                <Link {...props} to="/settings/organization/invite" />
              )}
              size="sm"
            >
              <ItemMedia variant="icon">
                <IconUserPlus />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Invite members</ItemTitle>
              </ItemContent>
              <IconChevronRight className="icon-chevron-right" />
            </Item>
          ) : null}
          <Item
            data-pref="invitations"
            render={(props) => <Link {...props} to="/invitations" />}
            size="sm"
          >
            <ItemMedia variant="icon">
              <IconMail />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Your invitations</ItemTitle>
            </ItemContent>
            <InvitationCount />
            <IconChevronRight className="icon-chevron-right" />
          </Item>
        </PageRows>
      </PageSection>
    </PageShell>
  );
}

/**
 * One organization: a building for a shared one, a person for their own ("Personal"). The one they
 * work in is ticked and does nothing (`aria-current`); another is a button that works in it.
 */
function OrganizationOption({
  current,
  disabled,
  onChoose,
  organization,
}: {
  current: boolean;
  disabled: boolean;
  onChoose: () => void;
  organization: OrganizationSummary;
}) {
  const Mark = organization.personal ? IconUserCircle : IconBuilding;
  const body = (
    <>
      <ItemMedia variant="icon">
        <Mark />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="[overflow-wrap:anywhere]">
          {organizationLabel(organization)}
        </ItemTitle>
      </ItemContent>
    </>
  );
  if (current)
    return (
      <Item
        aria-current="true"
        data-organization-id={organization.id}
        size="sm"
      >
        {body}
        <IconCheck aria-label="Current" className="icon-chevron-right" />
      </Item>
    );
  return (
    <Item
      data-organization-id={organization.id}
      onClick={onChoose}
      render={<button disabled={disabled} type="button" />}
      size="sm"
    >
      {body}
      <IconChevronRight className="icon-chevron-right" />
    </Item>
  );
}
