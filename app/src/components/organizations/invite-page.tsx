import { useQuery } from "@tanstack/react-query";
import { Link, Navigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { PageSection, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  deploymentCapabilitiesQueryOptions,
  useRedesignAnswer,
} from "@/lib/deployment/queries";
import {
  type OrganizationSummary,
  useOrganizationChoices,
} from "@/lib/organizations/queries";
import {
  type InviteDraft,
  takeInviteAfterSeat,
} from "@/lib/organizations/seat";
import {
  InvitationLinkToCopy,
  InviteFields,
  InviteSubmit,
  invitationSentWords,
  inviteLine,
  useInviteForm,
} from "./sent-invitations-section";

const ORGANIZATION = "/settings/organization" as const;

/**
 * INVITE A MEMBER, in the new design: the organization's Invite as a page of its own, opened from
 * the organization's row. The same invitation as today's Invite dialog (`useInviteForm`): the
 * address and the role, what a seat costs, Add a seat where the server asks for one, and once sent,
 * whether OpenBot emailed the person or the link to pass on. Only for an owner or an admin; today's
 * design invites from its dialog, so there this address goes back to the organization.
 */
export function InvitePage() {
  const redesign = useRedesignAnswer();
  const choices = useOrganizationChoices();
  const organization = choices?.organizations.find(
    (one) => one.id === choices.currentId,
  );
  // Decided on the server's answer, never before it is in (`useRedesignAnswer`).
  if (redesign === undefined) return null;
  if (!redesign) return <Navigate replace to={ORGANIZATION} />;
  if (!organization) return null;
  if (!isOrganizationAdmin(organization.role))
    return <Navigate replace to={ORGANIZATION} />;
  return <Invite organization={organization} />;
}

function Invite({ organization }: { organization: OrganizationSummary }) {
  const hosted =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.hostedSignIn === true;
  // An invitation kept while a seat was added, read once on arrival.
  const [draft, setDraft] = useState<InviteDraft | null>(null);
  useEffect(() => {
    const kept = takeInviteAfterSeat(organization.id);
    if (kept) setDraft(kept);
  }, [organization.id]);
  const form = useInviteForm({ draft, open: true, organization });
  const { sent } = form;
  const back = { label: "Organization", linkProps: { to: ORGANIZATION } };

  if (sent) {
    const words = invitationSentWords(sent);
    return (
      <PageShell backButton={back} title={words.title}>
        <PageSection>
          <p data-slot="page-intro" role="status">
            {words.line}
          </p>
          {sent.delivery === "link" ? (
            <div className="org-form">
              <InvitationLinkToCopy sent={sent} />
            </div>
          ) : null}
          <div className="org-actions">
            <Button render={(props) => <Link {...props} to={ORGANIZATION} />}>
              Done
            </Button>
          </div>
        </PageSection>
      </PageShell>
    );
  }

  return (
    <PageShell
      backButton={back}
      description={inviteLine(hosted)}
      title="Invite a member"
    >
      <PageSection>
        <div className="org-form">
          <InviteFields form={form} />
          <div className="org-actions">
            <InviteSubmit form={form} size="default" />
            <Button
              render={(props) => <Link {...props} to={ORGANIZATION} />}
              variant="ghost"
            >
              Cancel
            </Button>
          </div>
        </div>
      </PageSection>
    </PageShell>
  );
}
