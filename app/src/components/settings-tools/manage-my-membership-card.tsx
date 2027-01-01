import { Badge } from "@/components/gallery/frame";
import {
  type Icon,
  IconBuilding,
  IconCreditCard,
  IconLogout,
  IconMail,
  IconMailOff,
  IconPlus,
  IconUser,
} from "@/components/icons";
import { roleInSentence, roleName } from "@/lib/organizations/words";
import { ASK_SECTION, HELD_BACK_SECTION } from "@/lib/plan/people-words";
import { ADDRESS_NEEDED } from "@/lib/plan/words";
import { relativeTime } from "@/lib/relative-time";
import { RequestToJoinCard } from "./join-request-cards";
import { OwnRow, OwnSection } from "./own-rows";
import type { SettingsToolCardProps } from "./registry";
import { openScreen } from "./screen-link";
import { SettingsChangeCard, settingsChangeOf } from "./settings-change-card";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `manage_my_membership`, drawn: the organizations the person is in and the invitations waiting for
 * them, or one of them answered, left or made.
 *
 * A `list` reads as the organization menu and Invitations do: each organization with the person's
 * role in it, the one this conversation is in marked, then each invitation with who sent it. A
 * change is the shared change card, titled as the screen's own button ("Join Acme", "Leave Acme").
 * Joining or making one doesn't move the conversation, as Invitations says: the card says so, and
 * how to switch.
 */

type Organization = {
  id: string;
  name: string;
  role: string;
  current?: boolean;
};
type Invitation = {
  id: string;
  organization: string;
  role: string;
  invitedBy?: string | null;
  expired?: boolean;
  /** When it ends. Absent from an older server. */
  expiresAt?: string | null;
};

/** One person the plan names: who can add a card, or whose Bots wait on one. */
type PlanPerson = {
  id: string;
  email: string;
  name?: string | null;
  role: string;
};

export type MembershipOutput = {
  action?: string;
  summary?: string;
  /** `plan`: this organization's plan, with the people it names to the person asking. */
  plan?: {
    required?: boolean;
    status?: string;
    admins?: PlanPerson[];
    heldBack?: PlanPerson[];
    heldBackCount?: number;
    /** Whether a card is saved that pays by itself. Absent from an older server. */
    cardOnFile?: boolean;
    /** Only to an owner or an admin, while the billing address is missing. */
    billingAddressNeeded?: boolean;
    /** For an owner or an admin: the last card was declined. */
    cardDeclined?: boolean;
  };
  organizations?: Organization[];
  invitations?: Invitation[];
  organization?: { id: string; name: string; role: string };
  screen?: { label: string; path: string };
};

/** The organization a call named, as the person said it: an invitation's id names none. */
function named(args: Record<string, unknown>): string | undefined {
  const said = typeof args.id === "string" ? args.id.trim() : "";
  return said && !/^inv[_-]/i.test(said) ? said : undefined;
}

const ACT: Record<
  string,
  {
    title: (organization: string | undefined) => string;
    icon: Icon;
    done: string;
  }
> = {
  accept_invitation: {
    title: (name) => (name ? `Join ${name}` : "Join an organization"),
    icon: IconMail,
    done: "Joined",
  },
  decline_invitation: {
    title: (name) =>
      name ? `Decline the invitation to ${name}` : "Decline an invitation",
    icon: IconMailOff,
    done: "Declined",
  },
  leave_organization: {
    title: (name) => (name ? `Leave ${name}` : "Leave this organization"),
    icon: IconLogout,
    done: "Left",
  },
  create_organization: {
    title: () => "Make a new organization",
    icon: IconPlus,
    done: "Made",
  },
};

/** What an invitation says under its organization, as Invitations says it. */
function invitationLine(invitation: Invitation): string {
  if (invitation.expired)
    return invitation.invitedBy
      ? `This invitation has expired. Ask ${invitation.invitedBy} to send a new one.`
      : "This invitation has expired.";
  const invited = invitation.invitedBy
    ? `${invitation.invitedBy} invited you to join as ${roleInSentence(invitation.role)}.`
    : `You're invited to join as ${roleInSentence(invitation.role)}.`;
  const ends = invitation.expiresAt ? new Date(invitation.expiresAt) : null;
  return ends && !Number.isNaN(ends.getTime())
    ? `${invited} Expires ${relativeTime(ends.toISOString())}.`
    : invited;
}

function MembershipList({
  output,
  state,
  reason,
}: {
  output: MembershipOutput;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  return (
    <SettingsReadCard
      caption={output.summary ?? "The organizations you're in."}
      icon={IconBuilding}
      state={state}
      title="Your organizations"
      {...(output.screen
        ? {
            link: {
              to: output.screen.path,
              label: openScreen(output.screen.label),
            },
          }
        : {})}
      {...(reason ? { reason } : {})}
    >
      {output.organizations ? (
        <OwnSection
          empty="You aren't in an organization."
          title="Organizations"
        >
          {output.organizations.map((organization) => (
            <OwnRow
              description={roleName(organization.role)}
              id={organization.id}
              key={organization.id}
              media={<IconBuilding />}
              tag={
                organization.current ? (
                  <Badge>This conversation</Badge>
                ) : undefined
              }
              title={organization.name}
            />
          ))}
        </OwnSection>
      ) : null}
      {output.invitations ? (
        <OwnSection empty="No invitations." title="Invitations">
          {output.invitations.map((invitation) => (
            <OwnRow
              description={invitationLine(invitation)}
              id={invitation.id}
              key={invitation.id}
              media={invitation.expired ? <IconMailOff /> : <IconMail />}
              title={invitation.organization}
            />
          ))}
        </OwnSection>
      ) : null}
    </SettingsReadCard>
  );
}

/**
 * `plan`, drawn as the Organization page draws it: for a member whose Bots can't run, the owners and
 * admins who can add the card, each address a link to write to them; for an owner or an admin, the
 * members whose Bots can't run until one is added, and how many. The server's summary is the
 * caption, and the card opens the Organization page.
 */
function PlanPeople({
  output,
  state,
  reason,
}: {
  output: MembershipOutput;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const plan = output.plan;
  const held = plan?.heldBack;
  const admins = plan?.admins;
  // A saved card whose payment failed keeps nobody's Bots running: never "Nobody's Bots stop" under that.
  const failed = plan?.status === "past_due";
  const title = held
    ? HELD_BACK_SECTION.title
    : admins
      ? ASK_SECTION.title
      : "Your organization's plan";
  const more = held ? (plan?.heldBackCount ?? held.length) - held.length : 0;
  const row = (person: PlanPerson, mail: boolean) => {
    const named = person.name?.trim();
    const address = mail ? (
      <a
        className="underline underline-offset-2 hover:text-foreground"
        href={`mailto:${encodeURIComponent(person.email).replace("%40", "@")}`}
      >
        {person.email}
      </a>
    ) : (
      person.email
    );
    return (
      <OwnRow
        description={named ? address : roleName(person.role)}
        id={person.id}
        key={person.id}
        media={<IconUser />}
        tag={mail ? <Badge>{roleName(person.role)}</Badge> : undefined}
        title={named || address}
      />
    );
  };
  return (
    <SettingsReadCard
      caption={output.summary ?? "Your organization's plan."}
      icon={IconCreditCard}
      state={state}
      title={title}
      {...(output.screen
        ? {
            link: {
              to: output.screen.path,
              label: openScreen(output.screen.label),
            },
          }
        : {})}
      {...(reason ? { reason } : {})}
    >
      {held ? (
        <OwnSection empty="Nobody is waiting on a card." title={title}>
          {[
            ...held.map((person) => row(person, false)),
            ...(more > 0
              ? [
                  <p
                    className="px-3 py-2.5 text-muted-foreground text-sm"
                    key="more"
                  >
                    And {more} more
                  </p>,
                ]
              : []),
          ]}
        </OwnSection>
      ) : admins ? (
        <OwnSection empty="Nobody to name yet." title={title}>
          {admins.map((person) => row(person, true))}
        </OwnSection>
      ) : null}
      {plan?.cardOnFile || plan?.cardDeclined || plan?.billingAddressNeeded ? (
        <OwnSection empty="No card is saved." title="Billing">
          {[
            ...(plan.cardOnFile
              ? [
                  <OwnRow
                    description={
                      failed
                        ? "The last payment on it didn't go through."
                        : "Nobody's Bots stop when they use up their own free Bot runs."
                    }
                    id="card"
                    key="card"
                    media={<IconCreditCard />}
                    tag={
                      failed ? (
                        <Badge tone="caution">Payment failed</Badge>
                      ) : (
                        <Badge>Saved</Badge>
                      )
                    }
                    title="Card"
                  />,
                ]
              : []),
            ...(plan.cardDeclined
              ? [
                  <OwnRow
                    description="Add another card to keep everyone's Bots running."
                    id="card"
                    key="card"
                    media={<IconCreditCard />}
                    tag={<Badge tone="caution">Declined</Badge>}
                    title="Card"
                  />,
                ]
              : []),
            ...(plan.billingAddressNeeded
              ? [
                  <OwnRow
                    description={ADDRESS_NEEDED.said}
                    id="billing-address"
                    key="billing-address"
                    media={<IconBuilding />}
                    tag={<Badge>Missing</Badge>}
                    title="Billing address"
                  />,
                ]
              : []),
          ]}
        </OwnSection>
      ) : null}
    </SettingsReadCard>
  );
}

export function ManageMyMembershipCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const read = (output ?? {}) as MembershipOutput;
  const action =
    read.action ?? (typeof args.action === "string" ? args.action : "list");
  if (action === "plan")
    return (
      <PlanPeople output={read} state={state} {...(reason ? { reason } : {})} />
    );
  // The person's own ask: never titled with the organization, which the card never names.
  if (action === "request_to_join")
    return (
      <RequestToJoinCard
        args={args}
        state={state}
        {...(reason ? { reason } : {})}
      />
    );
  if (action === "list")
    return (
      <MembershipList
        output={read}
        state={state}
        {...(reason ? { reason } : {})}
      />
    );
  const act = ACT[action] ?? {
    title: () => "Change which organizations you're in",
    icon: IconBuilding,
    done: "Changed",
  };
  const organization = read.organization?.name ?? named(args);
  const change = settingsChangeOf(output);
  // Said once: the server's summary may already say the conversation stays where it is.
  const stays =
    state === "done" &&
    (action === "accept_invitation" || action === "create_organization") &&
    !/stays where it is/i.test(change?.summary ?? "");
  return (
    <SettingsChangeCard
      change={change}
      icon={act.icon}
      state={state}
      stateLabels={{ done: act.done }}
      title={act.title(organization)}
      {...(reason ? { reason } : {})}
      {...(state === "done" && read.screen
        ? {
            link: {
              to: read.screen.path,
              label: openScreen(read.screen.label),
            },
          }
        : {})}
    >
      {stays ? (
        <p
          className="flex items-start gap-1.5 text-muted-foreground text-xs"
          data-stays
        >
          <IconBuilding aria-hidden className="mt-px size-3.5 shrink-0" />
          <span>
            This conversation stays where it is. To switch, press your name at
            the foot of the sidebar and choose it.
          </span>
        </p>
      ) : null}
    </SettingsChangeCard>
  );
}
