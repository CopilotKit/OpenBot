import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { IconMail, IconMailOff } from "@/components/icons";
import { PageEmpty, PageRows, PageShell } from "@/components/layout/page-shell";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { hostedSignInAddress } from "@/lib/auth/hosted";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import {
  acceptInvitationMutationOptions,
  declineInvitationMutationOptions,
} from "@/lib/organizations/mutations";
import {
  type ReceivedInvitation,
  receivedInvitationQueryOptions,
  receivedInvitationsQueryOptions,
} from "@/lib/organizations/queries";
import { receivedInvitationLine } from "@/lib/organizations/words";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { useSwitchOrganization } from "./use-switch-organization";

/**
 * Whether invitations are answered at OpenBot Cloud's hosted sign-in (`hostedSignIn`): there the
 * invitation is the hosted sign-in's (Clerk's), and only the person's own session there can accept
 * it, as Clerk's own organization switcher does (`getOrganizationInvitations`, then `accept()`).
 */
function useHostedInvitations(): boolean {
  return (
    useQuery(deploymentCapabilitiesQueryOptions()).data?.hostedSignIn === true
  );
}

/**
 * Accept on OpenBot Cloud: the hosted sign-in with the organization named. Signed in there, it
 * accepts the person's waiting invitation to that organization with their own session and makes it
 * active; the callback then takes the membership into OpenBot and lands them working in it, on Home.
 * Somebody signed out there signs in first and comes back to the same step. A whole page load, as
 * every hosted sign-in is. The server refuses the in-app accept on Cloud (the invitation isn't
 * OpenBot's to accept), which is why a person who had signed up before being invited was stuck.
 */
export function acceptAtCloudHref(organizationId: string): string {
  return hostedSignInAddress(window.location.origin, { organizationId });
}

/**
 * One invitation as the person it was sent to sees it, in whatever state it is in.
 *
 * Waiting, it offers Accept and Decline. Accepting does not move the person: they keep working
 * where they were, and the row then offers the switch. On OpenBot Cloud, Accept goes through the
 * hosted sign-in instead ({@link acceptAtCloudHref}) and lands them in the organization. Expired,
 * declined or canceled, it says so and offers nothing. A refusal is drawn under the row in the
 * server's own sentence while the invitation still waits; one that expired or was canceled
 * meanwhile is said by the row itself.
 */
export function InvitationRow({
  invitation,
  onAccepted,
}: {
  invitation: ReceivedInvitation;
  /** Told when the person has joined, for a list the accepted invitation then leaves. */
  onAccepted?: (invitation: ReceivedInvitation) => void;
}) {
  const accepting = acceptInvitationMutationOptions(queryClient);
  const accept = useMutation({
    ...accepting,
    /*
     * Told before the lists are read again, not from the button's own callback: reading them again
     * takes an accepted invitation out of the list, and this row with it, and a row that has gone
     * hears nothing. Declaring an `onSuccess` over the spread replaces the factory's, so it is
     * called here, by hand.
     */
    onSuccess: async (...args) => {
      onAccepted?.({ ...invitation, status: "accepted" });
      await accepting.onSuccess?.(...args);
    },
  });
  const decline = useMutation(declineInvitationMutationOptions(queryClient));
  const hosted = useHostedInvitations();
  const switching = useSwitchOrganization();
  const current = useCurrentOrganizationId();
  const busy = accept.isPending || decline.isPending;
  /*
   * Only while the invitation still waits. A refusal that changed it (it expired or was canceled
   * meanwhile) has the row read again, and the row's own line then says what happened, so the
   * refusal under it would say the same thing twice in two wordings.
   */
  const failure =
    invitation.status === "pending" ? (accept.error ?? decline.error) : null;
  const { name } = invitation.organization;

  return (
    <>
      <Item size="sm">
        <ItemContent className="min-w-48">
          <ItemTitle>{name}</ItemTitle>
          <ItemDescription className="line-clamp-none">
            {receivedInvitationLine(invitation)}
          </ItemDescription>
        </ItemContent>
        {invitation.status === "pending" ? (
          <ItemActions>
            <Button
              aria-label={`Decline invitation to ${name}`}
              disabled={busy}
              onClick={() => {
                accept.reset();
                decline.mutate(invitation.id);
              }}
              size="sm"
              variant="outline"
            >
              {decline.isPending ? "Declining…" : "Decline"}
            </Button>
            {hosted ? (
              <a
                aria-disabled={busy || undefined}
                aria-label={`Accept invitation to ${name}`}
                className={cn(
                  buttonVariants({ size: "sm" }),
                  busy && "pointer-events-none opacity-50",
                )}
                href={acceptAtCloudHref(invitation.organization.id)}
              >
                Accept
              </a>
            ) : (
              <Button
                aria-label={`Accept invitation to ${name}`}
                disabled={busy}
                onClick={() => {
                  decline.reset();
                  accept.mutate(invitation.id);
                }}
                size="sm"
              >
                {accept.isPending ? "Accepting…" : "Accept"}
              </Button>
            )}
          </ItemActions>
        ) : invitation.status === "accepted" &&
          invitation.organization.id !== current ? (
          <ItemActions className="min-w-0">
            <Button
              className="max-w-full"
              disabled={switching.pending}
              onClick={() => switching.run(invitation.organization.id)}
              size="sm"
            >
              <span className="truncate">Switch to {name}</span>
            </Button>
          </ItemActions>
        ) : null}
      </Item>
      {failure ? (
        <p className="px-4 pb-3 text-destructive text-sm" role="alert">
          {failureSaid(failure)}
        </p>
      ) : null}
    </>
  );
}

/**
 * The invitations waiting for the person, whichever organization they are working in.
 *
 * One they accept leaves the server's list, so it is kept here as accepted until they leave the
 * page: the row is where the switch to the organization they just joined is offered.
 */
export function InvitationsPage() {
  const invitations = useQuery(receivedInvitationsQueryOptions());
  const [accepted, setAccepted] = useState<ReceivedInvitation[]>([]);
  const hosted = useHostedInvitations();
  const listed = invitations.data ?? [];
  const rows = [
    ...accepted.filter((one) => !listed.some((other) => other.id === one.id)),
    ...listed,
  ];

  return (
    <PageShell
      description={
        hosted
          ? "Accept an invitation to join an organization and start working in it."
          : "Accept an invitation to join an organization. You keep working where you are until you switch."
      }
      title="Invitations"
    >
      {invitations.isPending ? null : invitations.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(invitations.error)}
        </p>
      ) : rows.length === 0 ? (
        <PageEmpty icon={IconMail} title="No invitations">
          When somebody invites you to an organization, it shows here.
        </PageEmpty>
      ) : (
        <PageRows>
          {rows.map((invitation, index) => (
            <Fragment key={invitation.id}>
              <InvitationRow
                invitation={invitation}
                onAccepted={(joined) =>
                  setAccepted((before) => [
                    joined,
                    ...before.filter((one) => one.id !== joined.id),
                  ])
                }
              />
              {index !== rows.length - 1 && <Separator />}
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageShell>
  );
}

/**
 * The page an invitation's link opens: that one invitation, in whatever state it is in. One the
 * server does not find for this person is said so, with the one thing to check.
 */
export function InvitationPage({ invitationId }: { invitationId: string }) {
  const invitation = useQuery(receivedInvitationQueryOptions(invitationId));

  return (
    <PageShell
      backButton={{ label: "Invitations", linkProps: { to: "/invitations" } }}
      title="Invitation"
    >
      {invitation.isPending ? null : invitation.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(invitation.error)}
        </p>
      ) : invitation.data === null ? (
        <PageEmpty icon={IconMailOff} title="Invitation not found">
          Check that you're signed in with the address it was sent to.
        </PageEmpty>
      ) : (
        <PageRows>
          <InvitationRow invitation={invitation.data} />
        </PageRows>
      )}
    </PageShell>
  );
}
