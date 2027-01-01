import { useState } from "react";
import {
  IconMail,
  IconMailOff,
  IconSearch,
  IconShieldCheck,
  IconUser,
  IconUserMinus,
  IconUserPlus,
  IconUsers,
} from "@/components/icons";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { copyText } from "@/components/settings/linked-accounts";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  invitationExpires,
  invitationLink,
  roleName,
} from "@/lib/organizations/words";
import { linkForThisComputer, usePublicAppAddress } from "@/lib/public-address";
import {
  type AdminCardState,
  AdminChangeCard,
  AdminChangeDetails,
} from "./admin-card-parts";
import type {
  ChangeView,
  ListedInvitation,
  ListedMember,
  PeopleListResult,
  PeopleResult,
} from "./admin-tool-results";
import { ListRows, NoteLine, NothingListed } from "./organization-card-parts";
import { openScreen } from "./screen-link";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `manage_people`: an invitation sent or canceled, a change between admin and member, or a removal,
 * drawn as the Members list on Organization settings draws a person, with their role before and
 * after. An invitation that wasn't emailed offers its link, as the invite dialog does.
 *
 * Its two reads, a page of the members or of the invitations waiting, are drawn as the Members and
 * Invitations lists draw them, with the search the Bot asked and a line saying there's more.
 */

/** The mark for what was asked: the tool's own `action` and `role`, from its result or its arguments. */
function iconOf(asked: { action?: unknown; role?: unknown } | undefined) {
  if (asked?.action === "invite") return IconUserPlus;
  if (asked?.action === "remove") return IconUserMinus;
  if (asked?.action === "cancel_invitation") return IconMailOff;
  return asked?.role === "admin" ? IconShieldCheck : IconUser;
}

const isList = (
  result: PeopleResult | PeopleListResult | undefined,
): result is PeopleListResult =>
  result?.action === "list_members" || result?.action === "list_invitations";

export function ManagePeopleCard({
  result,
  asked,
  state,
  message,
}: {
  result?: PeopleResult | PeopleListResult;
  /** What the Bot asked for, which says what the card is about before there's a result. */
  asked?: { action?: unknown; role?: unknown };
  state: AdminCardState;
  message?: string;
}) {
  if (
    isList(result) ||
    asked?.action === "list_members" ||
    asked?.action === "list_invitations"
  )
    return (
      <PeopleListCard
        action={
          isList(result)
            ? result.action
            : asked?.action === "list_invitations"
              ? "list_invitations"
              : "list_members"
        }
        result={isList(result) ? result : undefined}
        state={state}
        {...(message ? { reason: message } : {})}
      />
    );
  const change = result as PeopleResult | undefined;
  return (
    <AdminChangeCard
      caption={change ? `${change.organization} · Members` : "Members"}
      footer={
        change && state === "done" && change.action === "invite" ? (
          <InvitationNote result={change} />
        ) : null
      }
      icon={iconOf(
        change ? { action: change.action, role: change.person?.role } : asked,
      )}
      message={message}
      result={change}
      state={state}
      title={change?.summary ?? "Manage people"}
    />
  );
}

/** How the person invited hears of it: OpenBot emailed them, or here's the link to send. */
function InvitationNote({ result }: { result: PeopleResult }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const publicAddress = usePublicAppAddress();
  const email = result.person?.email;
  if (!email) return null;
  if (result.delivery === "emailed")
    return (
      <p className="text-muted-foreground text-sm">
        We emailed {email} an invitation.
      </p>
    );
  if (!result.invitationId) return null;
  // Never a bare path: where nobody else can open this OpenBot, the link that opens here.
  const link =
    publicAddress === null
      ? linkForThisComputer(invitationLink(result.invitationId, null))
      : invitationLink(result.invitationId, publicAddress);
  return (
    <div className="space-y-1.5">
      <p className="text-muted-foreground text-sm">
        Copy the link and send it to {email}.
      </p>
      <div className="flex items-center gap-2 rounded-lg border border-border bg-muted py-1.5 pr-1.5 pl-3">
        <span className="min-w-0 flex-1 truncate font-mono text-xs">
          {link}
        </span>
        <Button
          aria-label={`Copy link for ${email}`}
          onClick={async () =>
            setCopied(await copyText(link, navigator.clipboard))
          }
          size="sm"
          variant="outline"
        >
          {copied ? "Copied" : "Copy link"}
        </Button>
      </div>
      {copied === false ? (
        <p className="text-destructive text-xs" role="alert">
          Couldn't copy the link. Select it and copy it yourself.
        </p>
      ) : null}
    </div>
  );
}

/** What the approval card shows while it waits. */
export function ManagePeopleApproval({
  change,
  asked,
}: {
  change: ChangeView;
  asked?: { action?: unknown; role?: unknown };
}) {
  return <AdminChangeDetails headline icon={iconOf(asked)} result={change} />;
}

/* ------------------------------------------------------------------------------------------------
 * The lists
 * --------------------------------------------------------------------------------------------- */

const INVITATION_STATUS: Record<string, string> = {
  pending: "Pending",
  expired: "Expired",
  declined: "Declined",
};

/** An invitation's second line, as the Invitations list writes it, then who sent it. */
function invitationLine(invitation: ListedInvitation): string {
  const parts = [roleName(invitation.role)];
  const status = INVITATION_STATUS[invitation.status];
  if (status) parts.push(status);
  const expires =
    invitation.status === "pending" && invitation.expiresAt
      ? invitationExpires(invitation.expiresAt)
      : "";
  if (expires) parts.push(expires);
  if (invitation.invitedBy) parts.push(`Sent by ${invitation.invitedBy}`);
  return parts.join(" · ");
}

/** A member's second line, as the Members list writes it: their address, then their role. */
function memberLine(member: ListedMember): string {
  return member.name !== member.email
    ? `${member.email} · ${roleName(member.role)}`
    : roleName(member.role);
}

function PeopleListCard({
  action,
  result,
  state,
  reason,
}: {
  action: PeopleListResult["action"];
  result: PeopleListResult | undefined;
  state: AdminCardState;
  reason?: string;
}) {
  const members = action === "list_members";
  const title = members ? "Members" : "Invitations";
  const rows = members
    ? (result?.members.length ?? 0)
    : (result?.invitations.length ?? 0);
  const screen = result?.screens[0];
  const search = result?.search ?? null;
  const caption =
    rows === 0
      ? members
        ? "Nobody here."
        : "No invitations waiting."
      : `${rows}${result?.nextCursor ? "+" : ""} ${
          members
            ? rows === 1
              ? "person"
              : "people"
            : rows === 1
              ? "invitation"
              : "invitations"
        }${result?.organization ? ` in ${result.organization}` : ""}`;
  return (
    <SettingsReadCard
      caption={caption}
      icon={members ? IconUsers : IconMail}
      state={state}
      title={title}
      {...(screen
        ? { link: { to: screen.path, label: openScreen(screen.label) } }
        : {})}
      {...(reason ? { reason } : {})}
    >
      {search ? (
        <NoteLine icon={IconSearch}>Matching “{search}”</NoteLine>
      ) : null}
      {result && members && result.members.length > 0 ? (
        <ListRows
          keyOf={(one) => one.email}
          label="Members"
          rows={result.members}
        >
          {(member) => (
            <Item data-member={member.email} size="sm">
              <ItemMedia>
                <PersonAvatar
                  person={{
                    name: member.name !== member.email ? member.name : null,
                    email: member.email,
                    image: null,
                  }}
                />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="w-auto min-w-0">
                  <span className="truncate">{member.name}</span>
                </ItemTitle>
                {/* Wraps rather than cuts: the role is at the end, after a long address. */}
                <ItemDescription className="line-clamp-none [overflow-wrap:anywhere]">
                  {memberLine(member)}
                </ItemDescription>
              </ItemContent>
            </Item>
          )}
        </ListRows>
      ) : null}
      {result && !members && result.invitations.length > 0 ? (
        <ListRows
          keyOf={(one) => one.email}
          label="Invitations"
          rows={result.invitations}
        >
          {(invitation) => (
            <Item data-invitation={invitation.email} size="sm">
              <ItemContent className="min-w-0">
                <ItemTitle className="line-clamp-none w-auto">
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {invitation.email}
                  </span>
                </ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {invitationLine(invitation)}
                </ItemDescription>
              </ItemContent>
            </Item>
          )}
        </ListRows>
      ) : null}
      {rows === 0 ? (
        <NothingListed>
          {search
            ? `Nobody matches “${search}”.`
            : members
              ? "Nobody is in this organization yet."
              : "Nobody has an invitation waiting."}
        </NothingListed>
      ) : null}
      {result?.nextCursor ? (
        <NoteLine>
          There are more. Ask your Bot for the next page, or open{" "}
          {screen?.label ?? "Organization settings"}.
        </NoteLine>
      ) : null}
    </SettingsReadCard>
  );
}
