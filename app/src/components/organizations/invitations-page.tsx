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
  ItemMedia,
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
  useCurrentOrganizationName,
} from "@/lib/organizations/queries";
import {
  acceptingNote,
  receivedInvitationLine,
} from "@/lib/organizations/words";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { useSwitchOrganization } from "./use-switch-organization";

/** An organization's initial, for its mark where it has no picture. */
function initialOf(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? "";
}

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
  const redesign = useRedesignDrawn();
  const busy = accept.isPending || decline.isPending;
  /*
   * Only while the invitation still waits. A refusal that changed it (it expired or was canceled
   * meanwhile) has the row read again, and the row's own line then says what happened, so the
   * refusal under it would say the same thing twice in two wordings.
   */
  const failure =
    invitation.status === "pending" ? (accept.error ?? decline.error) : null;
  const { name } = invitation.organization;

  const decliner = (
    <Button
      aria-label={`Decline invitation to ${name}`}
      disabled={busy}
      onClick={() => {
        accept.reset();
        decline.mutate(invitation.id);
      }}
      size={redesign ? "default" : "sm"}
      variant="outline"
    >
      {decline.isPending ? "Declining…" : "Decline"}
    </Button>
  );
  const accepter = hosted ? (
    /*
     * A link (it leaves for the hosted sign-in), drawn as the page's button and marked as one, so it
     * takes every rule a button in Settings takes (its 44px target among them), not a look of its own.
     */
    <a
      aria-disabled={busy || undefined}
      aria-label={`Accept invitation to ${name}`}
      className={cn(
        buttonVariants({ size: redesign ? "default" : "sm" }),
        busy && "pointer-events-none opacity-50",
      )}
      data-button-size={redesign ? "default" : "sm"}
      data-button-variant="default"
      data-slot="button"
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
      size={redesign ? "default" : "sm"}
    >
      {accept.isPending ? "Accepting…" : "Accept"}
    </Button>
  );
  const switcher =
    invitation.status === "accepted" &&
    invitation.organization.id !== current ? (
      <Button
        className="max-w-full"
        disabled={switching.pending}
        onClick={() => switching.run(invitation.organization.id)}
        size={redesign ? "default" : "sm"}
      >
        <span className="truncate">Switch to {name}</span>
      </Button>
    ) : null;
  const refusal = failure ? (
    <p className="px-4 pb-3 text-destructive text-sm" role="alert">
      {failureSaid(failure)}
    </p>
  ) : null;

  /*
   * The new design: the organization's initial, its name over what the invitation says, and the
   * answers under them as the page's own buttons, lined up with the words.
   */
  if (redesign)
    return (
      <div className="org-invite" data-invite-state={invitation.status}>
        <PageRows>
          <Item data-row="invitation" size="sm">
            <ItemMedia>
              <span
                aria-hidden="true"
                className="org-initials org-initials-large"
              >
                {initialOf(name)}
              </span>
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="[overflow-wrap:anywhere]">{name}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {receivedInvitationLine(invitation)}
              </ItemDescription>
            </ItemContent>
          </Item>
        </PageRows>
        {invitation.status === "pending" ? (
          <div className="org-actions">
            {decliner}
            {accepter}
          </div>
        ) : switcher ? (
          <div className="org-actions">{switcher}</div>
        ) : null}
        {refusal}
      </div>
    );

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
            {decliner}
            {accepter}
          </ItemActions>
        ) : switcher ? (
          <ItemActions className="min-w-0">{switcher}</ItemActions>
        ) : null}
      </Item>
      {refusal}
    </>
  );
}

/**
 * The new design's note under an invitation waiting for an answer (`.inviteReceipt + .setHint`): a
 * line above it, and where accepting leaves the person. Nothing once none is waiting.
 */
function AcceptingNote({
  invitations,
}: {
  invitations: readonly ReceivedInvitation[];
}) {
  const hosted = useHostedInvitations();
  const current = useCurrentOrganizationName();
  if (!invitations.some((one) => one.status === "pending")) return null;
  return (
    <p className="org-invite-note" data-slot="invitation-note">
      {acceptingNote(hosted, current)}
    </p>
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
  const redesign = useRedesignDrawn();
  const keep = (joined: ReceivedInvitation) =>
    setAccepted((before) => [
      joined,
      ...before.filter((one) => one.id !== joined.id),
    ]);

  return (
    <PageShell
      // The new design opens it from the organization's "Your invitations" row.
      backButton={
        redesign
          ? {
              label: "Organization",
              linkProps: { to: "/settings/organization" },
            }
          : undefined
      }
      /*
       * The new design has no sentence under the title: where accepting leaves the person is its
       * note under the invitations waiting for an answer (`AcceptingNote`).
       */
      description={
        redesign
          ? undefined
          : hosted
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
      ) : redesign ? (
        <>
          {rows.map((invitation) => (
            <InvitationRow
              invitation={invitation}
              key={invitation.id}
              onAccepted={keep}
            />
          ))}
          <AcceptingNote invitations={rows} />
        </>
      ) : (
        <PageRows>
          {rows.map((invitation, index) => (
            <Fragment key={invitation.id}>
              <InvitationRow invitation={invitation} onAccepted={keep} />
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
  const redesign = useRedesignDrawn();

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
      ) : redesign ? (
        <>
          <InvitationRow invitation={invitation.data} />
          <AcceptingNote invitations={[invitation.data]} />
        </>
      ) : (
        <PageRows>
          <InvitationRow invitation={invitation.data} />
        </PageRows>
      )}
    </PageShell>
  );
}
