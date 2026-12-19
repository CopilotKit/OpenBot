import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode, useId, useState } from "react";
import {
  IconCopy,
  IconLink,
  IconMail,
  IconUserQuestion,
  IconUsersGroup,
} from "@/components/icons";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { PeopleTypeahead } from "@/components/teams/people-typeahead";
import { TeamCombobox } from "@/components/teams/team-combobox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import type {
  ArtifactGrantRole,
  CreatedArtifactInvite,
} from "@/lib/api/generated/model";
import {
  AUDIENCE_ORDER,
  alreadyShared,
  audienceChoice,
  type KnownVisibility,
  knownInviteStatus,
  knownPolicy,
  knownRole,
  knownVisibility,
  noPublicAddress,
  outsideInvitesUnavailable,
  personLabel,
} from "@/lib/artifacts/sharing/known";
import {
  type ArtifactRef,
  createArtifactInviteMutationOptions,
  dismissArtifactAccessRequestMutationOptions,
  revokeArtifactInviteMutationOptions,
  setArtifactVisibilityMutationOptions,
  shareArtifactWithPersonMutationOptions,
  shareArtifactWithTeamMutationOptions,
  unshareArtifactWithPersonMutationOptions,
  unshareArtifactWithTeamMutationOptions,
} from "@/lib/artifacts/sharing/mutations";
import {
  type ArtifactSharing,
  artifactSharingQueryOptions,
} from "@/lib/artifacts/sharing/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { teamPickerPagesQueryOptions } from "@/lib/teams/queries";
import { queryClient } from "@/query-client";

const ROLES: Record<ArtifactGrantRole, string> = {
  viewer: "Viewer",
  editor: "Editor",
};

/** A role a grant can have, from the role the API answers with: an owner's never reaches a grant. */
const grantRole = (role: string): ArtifactGrantRole =>
  knownRole(role) === "viewer" ? "viewer" : "editor";

/**
 * The body of an artifact's Share dialog: who it is open to, the people and teams it is shared with
 * and their roles, outside people invited by email, requests for access, and its link. The dialog
 * around it (its title, where it opens) is the viewer's; this is everything inside it, for one
 * artifact of one organization.
 *
 * Every verdict is the server's (`sharing.access`): somebody who may only view sees the same lists
 * without the controls. Every change is saved as it is made, and the lists are read again from the
 * server's answer.
 */
export function ArtifactShareBody({
  organizationId,
  artifactId,
  organizationName,
}: {
  organizationId: string;
  artifactId: string;
  /** What the organization is called, for "Everyone in …". */
  organizationName?: string;
}) {
  const sharing = useQuery(
    artifactSharingQueryOptions(organizationId, artifactId),
  );
  if (sharing.isPending) return null;
  if (sharing.error)
    return (
      <p className="text-destructive text-sm" role="alert">
        {loadFailure(
          sharing.error,
          "Couldn't load who can see this artifact. Try again in a moment.",
        )}
      </p>
    );
  return (
    <ShareSections
      organizationName={organizationName}
      reference={{ organizationId, artifactId }}
      sharing={sharing.data}
    />
  );
}

function ShareSections({
  sharing,
  reference,
  organizationName,
}: {
  sharing: ArtifactSharing;
  reference: ArtifactRef;
  organizationName: string | undefined;
}) {
  const canShare = sharing.access.canShare;
  const deployment = useQuery(deploymentCapabilitiesQueryOptions());
  const capabilities = deployment.data;
  const edition = capabilities?.edition;
  // One person and no teams (single-user mode, as the server says: OpenBot Desktop), so there is
  // nobody to add. Not offered, and nothing asks for the people or teams that aren't there, not even
  // for the moment before the server has said which this is.
  const onlyYou = capabilities?.localEvaluation === true;
  const othersToAdd = !deployment.isPending && !onlyYou;
  // With no public address (OpenBot Desktop), nothing that reaches outside is offered, and one line
  // says why. The server refuses both anyway, a Bot's artifact_share included.
  const unreachable = noPublicAddress(sharing, edition);
  const outsideOffered = !(
    unreachable &&
    knownPolicy(sharing.policy.outsideInvites) === "unavailable" &&
    sharing.invites.length === 0
  );
  const visibility = useMutation(
    setArtifactVisibilityMutationOptions(queryClient),
  );
  const sharePerson = useMutation(
    shareArtifactWithPersonMutationOptions(queryClient),
  );
  const unsharePerson = useMutation(
    unshareArtifactWithPersonMutationOptions(queryClient),
  );
  const shareTeam = useMutation(
    shareArtifactWithTeamMutationOptions(queryClient),
  );
  const unshareTeam = useMutation(
    unshareArtifactWithTeamMutationOptions(queryClient),
  );
  const dismiss = useMutation(
    dismissArtifactAccessRequestMutationOptions(queryClient),
  );
  const revoke = useMutation(revokeArtifactInviteMutationOptions(queryClient));
  /** The invite asked about before it is removed, kept while the dialog closes. */
  const [uninviting, setUninviting] = useState<{
    id: string;
    email: string;
  } | null>(null);
  const [askingUninvite, setAskingUninvite] = useState(false);
  const failure =
    visibility.error ??
    sharePerson.error ??
    unsharePerson.error ??
    shareTeam.error ??
    unshareTeam.error ??
    dismiss.error ??
    // Said in the dialog that asked, while it is open.
    (askingUninvite ? null : revoke.error);
  const busy =
    visibility.isPending ||
    sharePerson.isPending ||
    unsharePerson.isPending ||
    shareTeam.isPending ||
    unshareTeam.isPending ||
    dismiss.isPending ||
    revoke.isPending;

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Audience
        busy={busy}
        onChange={(next) =>
          visibility.mutate({ ...reference, visibility: next })
        }
        onlyYou={onlyYou}
        organizationName={organizationName}
        sharing={sharing}
        unreachable={unreachable}
      />
      {canShare && othersToAdd ? (
        <AddPeopleAndTeams
          busy={busy}
          onPerson={(personId, role) =>
            sharePerson.mutate({ ...reference, personId, role })
          }
          onTeam={(teamId, role) =>
            shareTeam.mutate({ ...reference, teamId, role })
          }
          sharing={sharing}
        />
      ) : null}
      {failure ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(failure)}
        </p>
      ) : null}
      <WithAccess
        busy={busy}
        canShare={canShare}
        onPersonRole={(personId, role) =>
          sharePerson.mutate({ ...reference, personId, role })
        }
        onRemovePerson={(personId) =>
          unsharePerson.mutate({ ...reference, personId })
        }
        onRemoveTeam={(teamId) => unshareTeam.mutate({ ...reference, teamId })}
        onTeamRole={(teamId, role) =>
          shareTeam.mutate({ ...reference, teamId, role })
        }
        sharing={sharing}
      />
      {canShare && sharing.accessRequests.length > 0 ? (
        <Group title="Asking for access">
          {sharing.accessRequests.map((request, index) => {
            const role = grantRole(request.role);
            const name = personLabel(request.person);
            return (
              <Fragment key={request.id}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm" variant="muted">
                  <ItemMedia>
                    <PersonAvatar person={request.person} />
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle className="w-auto [overflow-wrap:anywhere]">
                      {name}
                    </ItemTitle>
                    <ItemDescription className="line-clamp-none">
                      {request.message
                        ? `Asks to be ${role === "editor" ? "an editor" : "a viewer"}: "${request.message}"`
                        : `Asks to be ${role === "editor" ? "an editor" : "a viewer"}.`}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions className="max-sm:basis-full max-sm:justify-end">
                    <Button
                      aria-label={`Turn down ${name}`}
                      disabled={busy}
                      onClick={() =>
                        dismiss.mutate({ ...reference, requestId: request.id })
                      }
                      size="sm"
                      variant="outline"
                    >
                      Turn down
                    </Button>
                    <Button
                      aria-label={`Share with ${name}`}
                      disabled={busy}
                      onClick={() =>
                        sharePerson.mutate({
                          ...reference,
                          personId: request.person.id,
                          role,
                        })
                      }
                      size="sm"
                    >
                      Share
                    </Button>
                  </ItemActions>
                </Item>
              </Fragment>
            );
          })}
        </Group>
      ) : null}
      {canShare && outsideOffered ? (
        <OutsidePeople
          busy={busy}
          onRevoke={(inviteId) => {
            const invited = sharing.invites.find((one) => one.id === inviteId);
            if (!invited) return;
            revoke.reset();
            setUninviting({ id: invited.id, email: invited.email });
            setAskingUninvite(true);
          }}
          reference={reference}
          sharing={sharing}
        />
      ) : null}
      <ConfirmDialog
        action="Remove"
        error={revoke.error}
        onConfirm={() => {
          if (!uninviting) return;
          revoke.mutate(
            { ...reference, inviteId: uninviting.id },
            { onSuccess: () => setAskingUninvite(false) },
          );
        }}
        onOpenChange={setAskingUninvite}
        open={askingUninvite}
        pending={revoke.isPending}
        pendingAction="Removing…"
        stacked
        title={`Remove ${uninviting?.email ?? "this person"}?`}
      >
        <p>
          Their code stops working, so they can't open it anymore. You can
          invite them again.
        </p>
      </ConfirmDialog>
    </div>
  );
}

/** A titled list of rows inside the dialog: muted rows, since a card's colour is the dialog's own. */
function Group({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="font-medium text-sm">{title}</h3>
      {description ? (
        <p className="text-muted-foreground text-sm">{description}</p>
      ) : null}
      <div className="overflow-hidden rounded-lg">{children}</div>
    </section>
  );
}

/**
 * Who the artifact is open to, and its link. Only its owner changes the audience. With no public
 * address (`unreachable`), "Anyone with the link" isn't offered at all, and the line says why.
 */
function Audience({
  sharing,
  organizationName,
  busy,
  onChange,
  unreachable,
  onlyYou,
}: {
  sharing: ArtifactSharing;
  organizationName: string | undefined;
  busy: boolean;
  onChange: (visibility: KnownVisibility) => void;
  unreachable: string | null;
  /** One person and no teams: nobody below to open it but its owner. */
  onlyYou: boolean;
}) {
  const id = useId();
  const [copied, setCopied] = useState(false);
  const current = knownVisibility(sharing.visibility);
  const effective = knownVisibility(sharing.effectiveVisibility);
  // Public stays listed only when it is what the artifact already is, so the box can say so.
  const offered = AUDIENCE_ORDER.filter(
    (value) => !(unreachable && value === "public" && current !== "public"),
  );
  const choices = Object.fromEntries(
    offered.map((value) => [
      value,
      audienceChoice(value, sharing, organizationName).label,
    ]),
  );
  const chosen = audienceChoice(current, sharing, organizationName);
  const publicChoice = audienceChoice("public", sharing, organizationName);
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="font-medium text-sm" id={`${id}-audience`}>
        Who can open it
      </h3>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Select
          disabled={!sharing.access.canChangeVisibility || busy}
          items={choices}
          onValueChange={(value) => {
            const next = knownVisibility(String(value));
            if (next !== current) onChange(next);
          }}
          value={current}
        >
          <SelectTrigger
            aria-labelledby={`${id}-audience`}
            className="min-w-0 flex-1"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {offered.map((value) => {
              const choice = audienceChoice(value, sharing, organizationName);
              return (
                <SelectItem
                  disabled={choice.unavailable !== null}
                  key={value}
                  value={value}
                >
                  {choice.label}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        <Button
          onClick={() =>
            void navigator.clipboard
              ?.writeText(sharing.url)
              .then(() => setCopied(true))
          }
          size="sm"
          type="button"
          variant="outline"
        >
          <IconLink />
          {copied ? "Copied" : "Copy link"}
        </Button>
      </div>
      <p className="text-muted-foreground text-sm">
        {current === "public" && effective !== "public"
          ? "An admin turned off public links, so only people in the organization can open it now."
          : onlyYou && current === "private"
            ? "Only you can open it."
            : chosen.description}
        {!sharing.access.canChangeVisibility
          ? " Only its owner can change this."
          : current !== "public" && publicChoice.unavailable && !unreachable
            ? ` ${publicChoice.unavailable}`
            : ""}
      </p>
      {unreachable ? (
        <p
          className="text-muted-foreground text-sm"
          data-slot="share-no-public-address"
        >
          {unreachable}
        </p>
      ) : null}
    </section>
  );
}

/** Share with a member of the organization or a team, as a viewer or an editor. */
function AddPeopleAndTeams({
  sharing,
  busy,
  onPerson,
  onTeam,
}: {
  sharing: ArtifactSharing;
  busy: boolean;
  onPerson: (personId: string, role: ArtifactGrantRole) => void;
  onTeam: (teamId: string, role: ArtifactGrantRole) => void;
}) {
  const id = useId();
  const [role, setRole] = useState<ArtifactGrantRole>("viewer");
  const shared = alreadyShared(sharing);
  // The first short page of teams says whether there is one to add: the picker searches the rest.
  const firstPage = useInfiniteQuery(teamPickerPagesQueryOptions()).data
    ?.pages[0];
  const offerTeams = Boolean(
    firstPage &&
      (firstPage.nextCursor ||
        firstPage.teams.some((team) => !shared.teams.has(team.id))),
  );
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium text-sm" id={`${id}-add`}>
          Share with people and teams
        </h3>
        <Select
          items={ROLES}
          onValueChange={(value) =>
            setRole(value === "editor" ? "editor" : "viewer")
          }
          value={role}
        >
          <SelectTrigger aria-label="Add as" size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value="viewer">Viewer</SelectItem>
            <SelectItem value="editor">Editor</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <PeopleTypeahead
        autoFocus={false}
        label="People to share it with"
        name="Add a person by name or email"
        onChoose={(person) => onPerson(person.id, role)}
        unavailable={(person) =>
          shared.people.has(person.id)
            ? person.id === sharing.owner.id
              ? "Owner"
              : "Has access"
            : null
        }
      />
      {offerTeams ? (
        <TeamCombobox
          className="w-full"
          disabled={busy}
          label="Add a team"
          offer={(team) => !shared.teams.has(team.id)}
          onChange={(team) => {
            if (team) onTeam(team.id, role);
          }}
          placeholder="Add a team"
          value={null}
        />
      ) : null}
    </section>
  );
}

/** The owner, then the people and teams the artifact is shared with, each with a role. */
function WithAccess({
  sharing,
  canShare,
  busy,
  onPersonRole,
  onRemovePerson,
  onTeamRole,
  onRemoveTeam,
}: {
  sharing: ArtifactSharing;
  canShare: boolean;
  busy: boolean;
  onPersonRole: (personId: string, role: ArtifactGrantRole) => void;
  onRemovePerson: (personId: string) => void;
  onTeamRole: (teamId: string, role: ArtifactGrantRole) => void;
  onRemoveTeam: (teamId: string) => void;
}) {
  const me = useQuery(currentUserQueryOptions()).data;
  const you = (personId: string) => personId === me?.id;
  return (
    <Group title="People with access">
      <Item size="sm" variant="muted">
        <ItemMedia>
          <PersonAvatar person={sharing.owner} />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="w-auto [overflow-wrap:anywhere]">
            {you(sharing.owner.id)
              ? `${personLabel(sharing.owner)} (you)`
              : personLabel(sharing.owner)}
          </ItemTitle>
          <ItemDescription>{sharing.owner.email}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <span className="text-muted-foreground text-sm">Owner</span>
        </ItemActions>
      </Item>
      {sharing.people.map((grant) => {
        const name = personLabel(grant.person);
        const role = grantRole(grant.role);
        const self = you(grant.person.id);
        return (
          <Fragment key={grant.person.id}>
            <Separator />
            <Item size="sm" variant="muted">
              <ItemMedia>
                <PersonAvatar person={grant.person} />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="w-auto [overflow-wrap:anywhere]">
                  {self ? `${name} (you)` : name}
                </ItemTitle>
                <ItemDescription>{grant.person.email}</ItemDescription>
              </ItemContent>
              <ItemActions className="max-sm:basis-full max-sm:justify-end">
                <GrantControls
                  busy={busy}
                  canChange={canShare}
                  canRemove={canShare || self}
                  name={name}
                  onRemove={() => onRemovePerson(grant.person.id)}
                  onRole={(next) => onPersonRole(grant.person.id, next)}
                  removeLabel={self ? "Leave" : "Remove"}
                  role={role}
                />
              </ItemActions>
            </Item>
          </Fragment>
        );
      })}
      {sharing.teams.map((grant) => {
        const role = grantRole(grant.role);
        return (
          <Fragment key={grant.team.id}>
            <Separator />
            <Item size="sm" variant="muted">
              <ItemMedia variant="icon">
                <IconUsersGroup />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="w-auto [overflow-wrap:anywhere]">
                  {grant.team.name}
                </ItemTitle>
                <ItemDescription>
                  {`Team, ${grant.team.memberCount} ${grant.team.memberCount === 1 ? "person" : "people"}`}
                </ItemDescription>
              </ItemContent>
              <ItemActions className="max-sm:basis-full max-sm:justify-end">
                <GrantControls
                  busy={busy}
                  canChange={canShare}
                  canRemove={canShare}
                  name={grant.team.name}
                  onRemove={() => onRemoveTeam(grant.team.id)}
                  onRole={(next) => onTeamRole(grant.team.id, next)}
                  removeLabel="Remove"
                  role={role}
                />
              </ItemActions>
            </Item>
          </Fragment>
        );
      })}
    </Group>
  );
}

/** A grant's role, and taking it away, where the person may; otherwise the role as a word. */
function GrantControls({
  name,
  role,
  canChange,
  canRemove,
  removeLabel,
  busy,
  onRole,
  onRemove,
}: {
  name: string;
  role: ArtifactGrantRole;
  canChange: boolean;
  canRemove: boolean;
  removeLabel: string;
  busy: boolean;
  onRole: (role: ArtifactGrantRole) => void;
  onRemove: () => void;
}) {
  return (
    <>
      {canChange ? (
        <Select
          disabled={busy}
          items={ROLES}
          onValueChange={(value) => {
            const next = value === "editor" ? "editor" : "viewer";
            if (next !== role) onRole(next);
          }}
          value={role}
        >
          <SelectTrigger aria-label={`Role for ${name}`} size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value="viewer">Viewer</SelectItem>
            <SelectItem value="editor">Editor</SelectItem>
          </SelectContent>
        </Select>
      ) : (
        <span className="text-muted-foreground text-sm">{ROLES[role]}</span>
      )}
      {canRemove ? (
        <Button
          aria-label={`${removeLabel} ${name}`}
          disabled={busy}
          onClick={onRemove}
          size="sm"
          variant="outline"
        >
          {removeLabel}
        </Button>
      ) : null}
    </>
  );
}

const INVITE_STATUS = {
  pending: "Invited, hasn't opened it yet",
  accepted: "Can view",
  expired: "Code ran out",
} as const;

/** Invite somebody outside the organization by email, and the people invited. */
function OutsidePeople({
  sharing,
  reference,
  busy,
  onRevoke,
}: {
  sharing: ArtifactSharing;
  reference: ArtifactRef;
  busy: boolean;
  onRevoke: (inviteId: string) => void;
}) {
  const id = useId();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<CreatedArtifactInvite | null>(null);
  const invite = useMutation(createArtifactInviteMutationOptions(queryClient));
  const unavailable = outsideInvitesUnavailable(sharing);
  const typed = email.trim();
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed);
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="font-medium text-sm">People outside the organization</h3>
      <p className="text-muted-foreground text-sm">
        {unavailable ??
          "They get an email with a one-time code that lets them view it without an OpenBot account."}
      </p>
      {unavailable ? null : (
        <form
          className="flex min-w-0 flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid) return;
            invite.mutate(
              { ...reference, invite: { email: typed } },
              {
                onSuccess: (created) => {
                  setEmail("");
                  setSent(created);
                },
              },
            );
          }}
        >
          <Input
            aria-label="Email address to invite"
            autoComplete="off"
            className="min-w-0 flex-1"
            id={`${id}-email`}
            onChange={(event) => {
              setEmail(event.target.value);
              invite.reset();
            }}
            placeholder="name@example.com"
            type="email"
            value={email}
          />
          <Button disabled={!valid || invite.isPending} size="sm" type="submit">
            <IconMail />
            {invite.isPending ? "Inviting…" : "Invite"}
          </Button>
        </form>
      )}
      {invite.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(invite.error)}
        </p>
      ) : null}
      {sent ? <InviteSent sent={sent} /> : null}
      {sharing.invites.length > 0 ? (
        <div className="overflow-hidden rounded-lg">
          {sharing.invites.map((one, index) => {
            const status = knownInviteStatus(one.status);
            return (
              <Fragment key={one.id}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm" variant="muted">
                  <ItemMedia variant="icon">
                    <IconUserQuestion />
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle className="w-auto [overflow-wrap:anywhere]">
                      {one.email}
                    </ItemTitle>
                    <ItemDescription>{INVITE_STATUS[status]}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      aria-label={`Remove ${one.email}`}
                      disabled={busy}
                      onClick={() => onRevoke(one.id)}
                      size="sm"
                      variant="outline"
                    >
                      Remove
                    </Button>
                  </ItemActions>
                </Item>
              </Fragment>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

/**
 * What was sent, said once. Where the email didn't go, the link and the code are shown here, the
 * only time they ever are, so the person can pass them on.
 */
function InviteSent({ sent }: { sent: CreatedArtifactInvite }) {
  const [copied, setCopied] = useState(false);
  if (sent.emailed)
    return (
      <p className="text-muted-foreground text-sm" role="status">
        {`Invited ${sent.invite.email}. They'll get an email with the link.`}
      </p>
    );
  return (
    <div
      className="flex min-w-0 flex-col gap-2 rounded-lg bg-muted/50 p-3 text-sm"
      role="status"
    >
      <p>
        {`The email to ${sent.invite.email} wasn't sent. Send them this link yourself. It's shown only once.`}
      </p>
      <p className="break-all font-mono text-xs">{sent.link}</p>
      <p className="text-muted-foreground">
        Or they can enter this code:{" "}
        <span className="font-mono text-foreground">{sent.code}</span>
      </p>
      <div>
        <Button
          onClick={() =>
            void navigator.clipboard
              ?.writeText(sent.link)
              .then(() => setCopied(true))
          }
          size="sm"
          type="button"
          variant="outline"
        >
          <IconCopy />
          {copied ? "Copied" : "Copy link"}
        </Button>
      </div>
    </div>
  );
}
