import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import {
  FirstVisitActions,
  GateCard,
  GateHeading,
} from "@/components/onboarding/first-visit";
import { acceptAtCloudHref } from "@/components/organizations/invitations-page";
import { useSwitchOrganization } from "@/components/organizations/use-switch-organization";
import { Button, buttonVariants } from "@/components/ui/button";
import { type HostedInvitation, hostedSignInAddress } from "@/lib/auth/hosted";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import {
  type AuthenticatedUser,
  authProvidersQueryOptions,
  currentUserQueryOptions,
  signedInUser,
} from "@/lib/auth/queries";
import { useGateRedesign } from "@/lib/deployment/gate-redesign";
import { appConfig } from "@/lib/generated/application-config";
import { failureSaid, loadFailureText } from "@/lib/load-failure";
import { organizationInWords } from "@/lib/organizations/label";
import {
  acceptInvitationMutationOptions,
  declineInvitationMutationOptions,
} from "@/lib/organizations/mutations";
import {
  ownOrganizationsQueryOptions,
  type ReceivedInvitation,
  receivedInvitationsQueryOptions,
} from "@/lib/organizations/queries";
import { receivedInvitationLine } from "@/lib/organizations/words";
import { searchTextEntry } from "@/lib/search-text";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * Where the button in a hosted OpenBot's invitation email opens: `?ticket=` is the invitation's
 * one-time ticket and `?organization=` the OpenBot organization it invites to. `__clerk_ticket` is
 * the same ticket under the name the hosted sign-in gives it, when somebody opens the hosted sign-in's
 * own invitation link and it sends them here, with `__clerk_status` beside it (see `invitationFrom`).
 *
 * Not behind sign-in: the person invited usually has no OpenBot account yet. Signed out, the page
 * says it is joining, then leaves for the hosted sign-in carrying the ticket, which signs them in or
 * up with it (up, with the address from the invitation, when the hosted sign-in says it has no
 * account yet) and brings them back to this OpenBot working in the organization. Somebody already
 * signed in is never asked to sign in: they answer the invitation here as the person they are, or
 * switch account when it was sent to another (`SignedInInvitation`).
 *
 * Without a ticket, or on an OpenBot that does not sign in through the hosted sign-in, there is
 * nothing to carry, so the page says so and offers the way into OpenBot, where any invitation waits.
 *
 * Every value is read as the text it was in the address (`searchText`): a ticket made of digits must
 * not become a number, or a different ticket.
 */
export const Route = createFileRoute("/accept-invite")({
  validateSearch: (search: Record<string, unknown>): AcceptInviteSearch => ({
    ...searchTextEntry("ticket", search.ticket),
    ...searchTextEntry("__clerk_ticket", search.__clerk_ticket),
    ...searchTextEntry("__clerk_status", search.__clerk_status),
    ...searchTextEntry("organization", search.organization),
  }),
  beforeLoad: async ({ context }) => {
    // Loaded first, like the sign-in screen, so the page paints with its answer: the way in, and
    // whether somebody is signed in already. A failure is the page's to say, not the router's.
    await Promise.all([
      context.queryClient
        .ensureQueryData(authProvidersQueryOptions())
        .catch(() => undefined),
      signedInUser(context.queryClient).catch(() => null),
    ]);
  },
  component: AcceptInviteScreen,
});

type AcceptInviteSearch = {
  ticket?: string;
  __clerk_ticket?: string;
  __clerk_status?: string;
  organization?: string;
};

/**
 * What the hosted sign-in should carry for the invitation in the address: its ticket and
 * organization; only the organization once the hosted sign-in says it is already accepted; or null
 * when the address carries no invitation at all.
 *
 * `__clerk_status=complete` is the hosted sign-in reporting that the person already had an account
 * and is signed in there, with the invitation accepted. The ticket is spent then, so it is not
 * passed on, and the person still has to sign in to this OpenBot, in that organization.
 *
 * `__clerk_status=sign_up` is the hosted sign-in reporting that the invited address has no account
 * yet. It is carried on, so the person is sent to sign up with the ticket, which takes the address
 * from the invitation. A sign-in with the ticket could only tell them there is no such account.
 */
function invitationFrom(
  search: AcceptInviteSearch,
): { invitation?: HostedInvitation } | null {
  const organizationId = search.organization?.trim() || undefined;
  if (search.__clerk_status === "complete")
    return organizationId ? { invitation: { organizationId } } : {};
  const ticket = (search.ticket ?? search.__clerk_ticket)?.trim();
  if (!ticket) return null;
  const signUp = search.__clerk_status === "sign_up";
  return {
    invitation: {
      ticket,
      ...(organizationId ? { organizationId } : {}),
      ...(signUp ? { signUp } : {}),
    },
  };
}

function AcceptInviteScreen() {
  const carried = invitationFrom(Route.useSearch());
  const signIn = useQuery(authProvidersQueryOptions());
  /*
   * Who is signed in, read as the app's gate reads it (loaded before the page, on a cold load from
   * the link too): the person, or null for nobody. A read that fails is taken as nobody, and the page
   * is the signed-out one it always was.
   */
  const me = useQuery(currentUserQueryOptions());
  const person = me.data ?? null;
  const hosted = signIn.data?.hosted === true;
  const organizationId = carried?.invitation?.organizationId;
  /*
   * Back to this OpenBot's own origin, like every sign-in; the server sends a person back nowhere
   * else whatever this says. `replace`, so Back from the hosted sign-in does not land here and send
   * the person straight out again. Somebody signed in answers here instead, as the person they are
   * signed in as, whenever the link names the organization. Still sent on: a bare ticket, and one
   * the hosted sign-in already accepted (`complete`, no ticket left), whose membership only that
   * sign-in brings into OpenBot.
   */
  const accepted =
    carried?.invitation !== undefined &&
    carried.invitation.ticket === undefined;
  const leaveFor =
    carried !== null &&
    hosted &&
    (person === null || !organizationId || accepted)
      ? hostedSignInAddress(window.location.origin, carried.invitation)
      : null;
  // not a gate: the page below draws its own failure from `.error`.
  const decided = !signIn.isPending && !me.isPending;

  useEffect(() => {
    if (decided && leaveFor) window.location.replace(leaveFor);
  }, [decided, leaveFor]);

  if (!decided) return null;

  if (person !== null && !leaveFor)
    return (
      <SignedInInvitation
        hosted={hosted}
        organizationId={organizationId}
        person={person}
      />
    );

  if (leaveFor)
    return (
      <AcceptInviteFrame
        title="Joining your organization…"
        description={`Taking you to ${appConfig.brand.productName} to accept the invitation.`}
      />
    );

  if (signIn.isError)
    return (
      <AcceptInviteFrame
        title="Couldn't open the invitation"
        description={loadFailureText(
          signIn.error,
          `Couldn't reach ${appConfig.brand.productName}. Try again in a moment.`,
        )}
      >
        <Button
          className="h-10 w-full tracking-tight"
          data-first-next=""
          disabled={signIn.isFetching}
          onClick={() => void signIn.refetch()}
          size="lg"
          variant="outline"
        >
          {signIn.isFetching ? "Trying again…" : "Try again"}
        </Button>
      </AcceptInviteFrame>
    );

  return (
    <AcceptInviteFrame
      title="Couldn't open the invitation"
      description={
        carried === null
          ? "This link is missing part of the invitation. Open it again from your email, or sign in to see your invitations."
          : "Sign in to see your invitations."
      }
    >
      <Link
        className={cn(
          buttonVariants({ size: "lg", variant: "outline" }),
          "h-10 w-full tracking-tight",
        )}
        data-first-next=""
        data-slot="button"
        to="/"
      >
        Open {appConfig.brand.productName}
      </Link>
    </AcceptInviteFrame>
  );
}

/**
 * Somebody already signed in opens the link: only what applies to them, never a way to sign in.
 *
 * - The invitation waits for them (it is in their own invitations, to the organization the link
 *   names): Accept or Decline as the person they are signed in as. Accepting lands them working in
 *   it; on OpenBot Cloud, Accept goes through the hosted sign-in with their own session, as the
 *   Invitations page's does (`acceptAtCloudHref`).
 * - They are in that organization already: open it.
 * - It is not theirs (it was sent to another address, or was answered or taken back): say whose
 *   account this is, and Switch account, which signs out and comes back to this same link, so it is
 *   taken up as the account it was sent to. Their own invitations are one step away.
 * - The link names no organization: it is missing part of the invitation; their invitations are
 *   where any waits.
 */
function SignedInInvitation({
  hosted,
  organizationId,
  person,
}: {
  hosted: boolean;
  organizationId: string | undefined;
  person: AuthenticatedUser;
}) {
  const invitations = useQuery({
    ...receivedInvitationsQueryOptions(),
    enabled: organizationId !== undefined,
  });
  const mine = useQuery({
    ...ownOrganizationsQueryOptions(),
    enabled: organizationId !== undefined,
  });
  const switching = useSwitchOrganization();
  const accept = useMutation(acceptInvitationMutationOptions(queryClient));
  const decline = useMutation(declineInvitationMutationOptions(queryClient));
  const signOut = useMutation(signOutMutationOptions(queryClient));
  const [answering, setAnswering] = useState<ReceivedInvitation>();
  const who = person.email;
  const yourInvitations = (
    <Link
      className={cn(
        buttonVariants({ size: "lg", variant: "outline" }),
        "h-10 w-full tracking-tight",
      )}
      data-slot="button"
      to="/invitations"
    >
      Your invitations
    </Link>
  );

  if (organizationId === undefined)
    return (
      <AcceptInviteFrame
        description="This link is missing part of the invitation. Open it again from your email, or find it in your invitations."
        title="Couldn't open the invitation"
      >
        {yourInvitations}
      </AcceptInviteFrame>
    );

  if (invitations.isPending || mine.isPending) return null;

  /*
   * Either read refused, with nothing to go on: said in the server's own sentence (a hold or a busy
   * OpenBot calmly), with Try again. It fell through to "This invitation isn't for this account",
   * which sent the person to switch accounts over a refusal that said something else entirely.
   */
  const unread =
    (invitations.data === undefined ? invitations.error : null) ??
    (mine.data === undefined ? mine.error : null);
  if (unread) {
    const retrying = invitations.isFetching || mine.isFetching;
    return (
      <AcceptInviteFrame
        description={loadFailureText(
          unread,
          unread.message ||
            "Couldn't load your invitations. Try again in a moment.",
        )}
        title="Couldn't open the invitation"
      >
        <Button
          className="h-10 w-full tracking-tight"
          data-first-next=""
          disabled={retrying}
          onClick={() => {
            if (invitations.isError) void invitations.refetch();
            if (mine.isError) void mine.refetch();
          }}
          size="lg"
          variant="outline"
        >
          {retrying ? "Trying again…" : "Try again"}
        </Button>
        {yourInvitations}
      </AcceptInviteFrame>
    );
  }

  if (decline.isSuccess)
    return (
      <AcceptInviteFrame
        description="It's gone from your invitations."
        title="Invitation declined"
      >
        <OpenProduct />
      </AcceptInviteFrame>
    );

  const member = mine.data?.organizations.find(
    (one) => one.id === organizationId,
  );
  /*
   * The invitation being answered stays on screen while it is: accepting takes it out of the
   * person's invitations and puts the organization in theirs before the switch lands them there.
   */
  const invitation =
    answering ??
    (member
      ? undefined
      : invitations.data?.find(
          (one) =>
            one.organization.id === organizationId && one.status === "pending",
        ));
  if (!invitation && member)
    return (
      <AcceptInviteFrame
        description={`Signed in as ${who}.`}
        title={`You're in ${organizationInWords(member)}`}
      >
        <Button
          className="h-10 w-full tracking-tight"
          data-first-next=""
          disabled={switching.pending}
          onClick={() => switching.run(member.id)}
          size="lg"
        >
          Open {organizationInWords(member)}
        </Button>
      </AcceptInviteFrame>
    );

  if (invitation) {
    const { name } = invitation.organization;
    const busy = accept.isPending || decline.isPending || switching.pending;
    const failure = accept.error ?? decline.error;
    return (
      <AcceptInviteFrame
        description={`${receivedInvitationLine(invitation)} You're signed in as ${who}.`}
        title={`Join ${name}`}
      >
        {hosted ? (
          <a
            aria-label={`Accept invitation to ${name}`}
            className={cn(
              buttonVariants({ size: "lg" }),
              "h-10 w-full tracking-tight",
            )}
            data-first-next=""
            data-slot="button"
            href={acceptAtCloudHref(invitation.organization.id)}
          >
            Accept
          </a>
        ) : (
          <Button
            aria-label={`Accept invitation to ${name}`}
            className="h-10 w-full tracking-tight"
            data-first-next=""
            disabled={busy}
            onClick={() => {
              decline.reset();
              setAnswering(invitation);
              accept.mutate(invitation.id, {
                onError: () => setAnswering(undefined),
                // Joined: they start working in it, at home there.
                onSuccess: () => switching.run(invitation.organization.id),
              });
            }}
            size="lg"
          >
            {accept.isPending || switching.pending ? "Joining…" : "Accept"}
          </Button>
        )}
        <Button
          aria-label={`Decline invitation to ${name}`}
          className="h-10 w-full tracking-tight"
          disabled={busy}
          onClick={() => {
            accept.reset();
            decline.mutate(invitation.id);
          }}
          size="lg"
          variant="outline"
        >
          {decline.isPending ? "Declining…" : "Decline"}
        </Button>
        {failure ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(failure)}
          </p>
        ) : null}
      </AcceptInviteFrame>
    );
  }

  return (
    <AcceptInviteFrame
      description={`You're signed in as ${who}. To accept it, switch to the account it was sent to.`}
      title="This invitation isn't for this account"
    >
      <Button
        className="h-10 w-full tracking-tight"
        data-first-next=""
        disabled={signOut.isPending}
        onClick={() => {
          // Signed out, the same link: it is taken up as whoever signs in next.
          const link = window.location.href;
          signOut.mutate(
            { returnTo: link },
            {
              onSuccess: ({ leaving }) => {
                if (!leaving) window.location.assign(link);
              },
            },
          );
        }}
        size="lg"
      >
        {signOut.isPending ? "Switching…" : "Switch account"}
      </Button>
      {yourInvitations}
      {signOut.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(signOut.error)}
        </p>
      ) : null}
    </AcceptInviteFrame>
  );
}

/** The way into OpenBot, at home. */
function OpenProduct() {
  return (
    <Link
      className={cn(
        buttonVariants({ size: "lg", variant: "outline" }),
        "h-10 w-full tracking-tight",
      )}
      data-first-next=""
      data-slot="button"
      to="/"
    >
      Open {appConfig.brand.productName}
    </Link>
  );
}

/**
 * The sign-in screen's own layout: the orb, a heading, one line, and what to do next. In the new
 * design, the first visit's card (`GateCard`), with what to do next at its foot.
 */
function AcceptInviteFrame({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: ReactNode;
}) {
  if (useGateRedesign())
    return (
      <GateCard name="accept-invite">
        <GateHeading lead={description} title={title} />
        {children ? <FirstVisitActions>{children}</FirstVisitActions> : null}
      </GateCard>
    );
  return (
    <div className="flex min-h-dvh w-full flex-col items-center pb-24">
      <div className="my-auto flex w-full max-w-82 flex-col items-center p-4">
        <OpenBotOrb size="56px" />
        <h1 className="mt-8 text-center font-medium text-2xl tracking-tight">
          {title}
        </h1>
        <p
          className="mt-3 text-pretty text-center text-muted-foreground text-sm"
          role="status"
        >
          {description}
        </p>
        {children ? (
          <div className="mt-8 flex w-full flex-col gap-2">{children}</div>
        ) : null}
      </div>
    </div>
  );
}
