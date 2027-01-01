import { useQuery } from "@tanstack/react-query";
import { Link, Navigate } from "@tanstack/react-router";
import {
  IconBuilding,
  IconCheck,
  IconChevronRight,
  IconMail,
  IconPlus,
  IconUserCircle,
  IconUserPlus,
  IconUsersGroup,
} from "@/components/icons";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { openNewOrganization } from "@/components/organizations/new-organization-dialog";
import { organizationLabel } from "@/components/organizations/organization-menu";
import { useSwitchRefusal } from "@/components/organizations/switch-guard";
import { useSwitchOrganization } from "@/components/organizations/use-switch-organization";
import { Item, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  deploymentCapabilitiesQueryOptions,
  useRedesignRefused,
} from "@/lib/deployment/queries";
import { embedConfig } from "@/lib/embed/config";
import {
  type OrganizationSummary,
  useCurrentOrganizationName,
  useOrganizationChoices,
} from "@/lib/organizations/queries";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { InvitationCount } from "./invitation-count";

/**
 * SWITCH ORGANIZATION, in the new design (the design's `organizations` page, under General): opened
 * from the rail's account menu, and on a phone, where there is no rail, from the end of General's
 * list. The person's organizations, the one they work
 * in ticked and the others a row each that works in it, with the same call the rail's menu makes
 * (`useSwitchOrganization`: the server switches, then home in the other one). Under the current
 * organization's name, Organization settings, Invite members for an owner or an admin of a shared
 * one, and Your invitations with how many wait. Under the list, New organization where the person
 * may make one, and the switch's warning when the switch's rule (switch-guard.ts) holds a switch.
 *
 * Only in the new design, and only where OpenBot lists organizations to switch in: today's design,
 * the personal edition and an embedded OpenBot (its sign-in pinned to one) go back to General.
 */
export function SwitchOrganizationPage() {
  const drawn = useRedesignDrawn();
  const edition = useQuery(deploymentCapabilitiesQueryOptions()).data?.edition;
  const choices = useOrganizationChoices();
  const organizationName = useCurrentOrganizationName();
  // A switch the rule holds (switch-guard.ts) is said here, under the list, as the design says it.
  const switching = useSwitchOrganization({ saysRefusal: true });
  const holding = useSwitchRefusal();
  const refused = holding === undefined ? undefined : switching.refused;
  const notOffered = useRedesignRefused();
  const embedded = embedConfig() !== undefined;

  if (notOffered || embedded || (edition !== undefined && edition !== "team"))
    return <Navigate replace to="/settings" />;
  // Opened afresh, the page waits for the frame to draw rather than leaving (useRedesignRefused).
  if (!drawn) return null;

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
            {/* Today's account menu offers a new organization under its list; so does this one. */}
            {choices.canCreate ? (
              <Item
                data-pref="new-organization"
                onClick={openNewOrganization}
                render={<button type="button" />}
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconPlus />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>New organization</ItemTitle>
                </ItemContent>
              </Item>
            ) : null}
          </PageRows>
        </PageSection>
      ) : null}
      {/*
       * The design's switch warning (`railSwitchWarning`, a settings hint): its words when the rule
       * holds a switch, read at once, gone once the files are sent or removed and the call has ended.
       * Between the two groups, the page's own spacing puts it 24px under the list.
       */}
      <p
        className="[overflow-wrap:anywhere]"
        data-page-hint=""
        data-slot="organization-switch-refused"
        hidden={!refused}
        role="alert"
      >
        {refused}
      </p>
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
