import {
  IconBuilding,
  IconLink,
  IconLock,
  IconMail,
  IconUsersGroup,
  IconWorld,
  IconX,
  type TablerIcon,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { copyText } from "@/components/settings/linked-accounts";
import { PeopleTypeahead } from "@/components/teams/people-typeahead";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  changeArtifactSharingMutationOptions,
  inviteToArtifactMutationOptions,
  type SharingChange,
} from "@/lib/artifacts/sharing/mutations";
import {
  type ArtifactGrantRole,
  type ArtifactSharing,
  type ArtifactVisibilityChoice,
  artifactSharingQueryOptions,
  policyAllows,
} from "@/lib/artifacts/sharing/queries";
import { failureSaid } from "@/lib/load-failure";
import { teamListQueryOptions } from "@/lib/teams/queries";
import { queryClient } from "@/query-client";

const AUDIENCES: Record<
  ArtifactVisibilityChoice,
  { label: string; icon: TablerIcon; says: string }
> = {
  private: {
    label: "Only people added",
    icon: IconLock,
    says: "Only you and the people and teams below can open it.",
  },
  organization: {
    label: "Everyone in the organization",
    icon: IconBuilding,
    says: "Anyone in the organization with the link can view it.",
  },
  public: {
    label: "Anyone with the link",
    icon: IconWorld,
    says: "Anyone with the link can view it without signing in. They see the artifact only, never the conversation.",
  },
};

const ROLES: Record<ArtifactGrantRole, string> = {
  viewer: "Viewer",
  editor: "Editor",
};

/** A role the server names, read as the API asks: one this app doesn't know is a viewer. */
const roleOf = (role: string): ArtifactGrantRole =>
  role === "editor" ? "editor" : "viewer";

/** An audience the server names, read as the API asks: one this app doesn't know is private. */
const audienceOf = (visibility: string): ArtifactVisibilityChoice =>
  visibility === "organization" || visibility === "public"
    ? visibility
    : "private";

/** A rough check, so a typo is caught before it is sent. The server checks properly. */
const looksLikeAnAddress = (text: string) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);

/**
 * Who can open an artifact, in one dialog: its link; who the link opens for (only people added,
 * everyone in the organization, or anyone); the people and teams it is shared with as Viewer or
 * Editor; people who asked for access; and people outside the organization invited by email, who
 * open it with a one-time code. Every change takes effect at once, and removing somebody ends their
 * access straight away. What the organization's policy turns off is shown off, with why.
 */
export function ShareDialog({
  artifactId,
  title,
  open,
  onOpenChange,
}: {
  artifactId: string;
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="truncate pr-8">Share “{title}”</DialogTitle>
          <DialogDescription>
            Choose who can open it. Changes take effect at once.
          </DialogDescription>
        </DialogHeader>
        {open ? <ShareBody artifactId={artifactId} /> : null}
        <DialogFooter className="mt-4">
          <Button onClick={() => onOpenChange(false)} size="sm" type="button">
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Apply = (change: Omit<SharingChange, "artifactId">) => void;

function ShareBody({ artifactId }: { artifactId: string }) {
  const sharing = useQuery(artifactSharingQueryOptions(artifactId));
  const change = useMutation(changeArtifactSharingMutationOptions(queryClient));
  const apply: Apply = (next) =>
    change.mutate({ artifactId, ...next } as SharingChange);

  return (
    <DialogBody className="mt-4 flex flex-col gap-5 overflow-y-auto">
      {sharing.isPending ? null : sharing.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(sharing.error)}
        </p>
      ) : (
        <>
          <LinkRow link={sharing.data.url} />
          <Audience apply={apply} sharing={sharing.data} />
          <Requests apply={apply} sharing={sharing.data} />
          <PeopleAndTeams apply={apply} sharing={sharing.data} />
          <Outside apply={apply} sharing={sharing.data} />
        </>
      )}
      {change.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(change.error)}
        </p>
      ) : null}
    </DialogBody>
  );
}

function LinkRow({ link }: { link: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md bg-muted px-2.5 text-sm">
          <IconLink
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
          <span className="truncate" title={link}>
            {link}
          </span>
        </div>
        <Button
          onClick={async () =>
            setCopied(await copyText(link, navigator.clipboard))
          }
          type="button"
          variant="outline"
        >
          {copied ? "Copied" : "Copy link"}
        </Button>
      </div>
      {copied === false ? (
        <p className="text-destructive text-xs" role="alert">
          Couldn't copy. Select the link and copy it yourself.
        </p>
      ) : null}
    </div>
  );
}

/** Why links anyone can open aren't offered, or nothing when they are. */
function publicLinksOffSentence(policy: string): string | null {
  if (policyAllows(policy)) return null;
  if (policy === "unavailable")
    return "This OpenBot has no public address, so it can't make links anyone can open.";
  return "An admin turned off links anyone can open, so it can only be shared inside the organization.";
}

function Audience({
  sharing,
  apply,
}: {
  sharing: ArtifactSharing;
  apply: Apply;
}) {
  const id = useId();
  const visibility = audienceOf(sharing.visibility);
  const effective = audienceOf(sharing.effectiveVisibility);
  const current = AUDIENCES[visibility];
  const Icon = current.icon;
  const publicOff = publicLinksOffSentence(sharing.policy.publicLinks);
  return (
    <section aria-labelledby={`${id}-label`} className="flex flex-col gap-2">
      <h3 className="font-medium text-xs" id={`${id}-label`}>
        Who the link opens for
      </h3>
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
          <Icon aria-hidden className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Select
            disabled={!sharing.access.canChangeVisibility}
            items={Object.fromEntries(
              Object.entries(AUDIENCES).map(([key, value]) => [
                key,
                value.label,
              ]),
            )}
            onValueChange={(value) => {
              if (typeof value === "string" && value !== visibility)
                apply({ visibility: audienceOf(value) });
            }}
            value={visibility}
          >
            <SelectTrigger aria-labelledby={`${id}-label`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(AUDIENCES) as ArtifactVisibilityChoice[]).map(
                (value) => (
                  <SelectItem
                    disabled={value === "public" && publicOff !== null}
                    key={value}
                    value={value}
                  >
                    {AUDIENCES[value].label}
                  </SelectItem>
                ),
              )}
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-xs">
            {AUDIENCES[effective].says}
          </p>
          {publicOff ? (
            <p className="text-muted-foreground text-xs">{publicOff}</p>
          ) : null}
          {!sharing.access.canChangeVisibility ? (
            <p className="text-muted-foreground text-xs">
              Only its owner can change who the link opens for.
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function RoleSelect({
  label,
  role,
  disabled,
  onChange,
}: {
  label: string;
  role: string;
  disabled: boolean;
  onChange: (role: ArtifactGrantRole) => void;
}) {
  return (
    <Select
      disabled={disabled}
      items={ROLES}
      onValueChange={(value) => {
        if (value === "viewer" || value === "editor") onChange(value);
      }}
      value={roleOf(role)}
    >
      <SelectTrigger aria-label={label} className="w-24" size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {(Object.keys(ROLES) as ArtifactGrantRole[]).map((value) => (
          <SelectItem key={value} value={value}>
            {ROLES[value]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function RemoveButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <Button
      aria-label={label}
      onClick={onClick}
      size="icon-sm"
      type="button"
      variant="ghost"
    >
      <IconX />
    </Button>
  );
}

/** People in the organization who asked to open it, for its owner and editors to answer. */
function Requests({
  sharing,
  apply,
}: {
  sharing: ArtifactSharing;
  apply: Apply;
}) {
  const id = useId();
  if (!sharing.access.canShare || sharing.accessRequests.length === 0)
    return null;
  return (
    <section aria-labelledby={`${id}-label`} className="flex flex-col gap-1">
      <h3 className="font-medium text-xs" id={`${id}-label`}>
        Asked for access
      </h3>
      <ul className="flex flex-col">
        {sharing.accessRequests.map((request) => {
          const name = request.person.name ?? request.person.email;
          return (
            <li
              className="flex min-w-0 flex-wrap items-center gap-3 py-1.5"
              key={request.id}
            >
              <PersonAvatar person={request.person} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-sm">{name}</p>
                <p className="truncate text-muted-foreground text-xs">
                  {request.message ??
                    `Asked to ${roleOf(request.role) === "editor" ? "edit" : "view"}`}
                </p>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  onClick={() => apply({ dismissRequest: request.id })}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  Dismiss
                </Button>
                <Button
                  onClick={() =>
                    apply({
                      person: {
                        personId: request.person.id,
                        role: roleOf(request.role),
                      },
                    })
                  }
                  size="sm"
                  type="button"
                >
                  Share
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function PeopleAndTeams({
  sharing,
  apply,
}: {
  sharing: ArtifactSharing;
  apply: Apply;
}) {
  const id = useId();
  const canShare = sharing.access.canShare;
  const teams = useQuery({ ...teamListQueryOptions(), enabled: canShare });
  const added = new Set([
    sharing.owner.id,
    ...sharing.people.map((grant) => grant.person.id),
  ]);
  const addedTeams = new Set(sharing.teams.map((grant) => grant.team.id));
  const offered = (teams.data?.teams ?? []).filter(
    (team) => !addedTeams.has(team.id),
  );
  const ownerName = sharing.owner.name ?? sharing.owner.email;
  return (
    <section aria-labelledby={`${id}-label`} className="flex flex-col gap-2">
      <h3 className="font-medium text-xs" id={`${id}-label`}>
        People and teams
      </h3>
      {canShare ? (
        // Stacked: the box for people, then the teams to add, each the dialog's width.
        <div className="flex flex-col gap-2">
          <div className="min-w-0 flex-1">
            <PeopleTypeahead
              autoFocus={false}
              label="People to share it with"
              name="Add people"
              onChoose={(person) =>
                apply({ person: { personId: person.id, role: "viewer" } })
              }
              unavailable={(person) =>
                person.id === sharing.owner.id
                  ? "Owner"
                  : added.has(person.id)
                    ? "Added"
                    : null
              }
            />
          </div>
          {offered.length > 0 ? (
            <Select
              items={Object.fromEntries(
                offered.map((team) => [team.id, team.name]),
              )}
              onValueChange={(value) => {
                if (typeof value === "string")
                  apply({ team: { teamId: value, role: "viewer" } });
              }}
              value={null}
            >
              <SelectTrigger aria-label="Add a team" className="w-full">
                <SelectValue placeholder="Add a team" />
              </SelectTrigger>
              <SelectContent>
                {offered.map((team) => (
                  <SelectItem key={team.id} value={team.id}>
                    {team.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>
      ) : null}
      <ul aria-label="Who it is shared with" className="flex flex-col">
        <li className="flex min-w-0 items-center gap-3 py-1.5">
          <PersonAvatar person={sharing.owner} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium text-sm">{ownerName}</p>
            {sharing.owner.name ? (
              <p className="truncate text-muted-foreground text-xs">
                {sharing.owner.email}
              </p>
            ) : null}
          </div>
          <span className="pr-2 text-muted-foreground text-xs">Owner</span>
        </li>
        {sharing.people.map((grant) => {
          const name = grant.person.name ?? grant.person.email;
          return (
            <li
              className="flex min-w-0 items-center gap-3 py-1.5"
              key={grant.person.id}
            >
              <PersonAvatar person={grant.person} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-sm">{name}</p>
                {grant.person.name ? (
                  <p className="truncate text-muted-foreground text-xs">
                    {grant.person.email}
                  </p>
                ) : null}
              </div>
              <RoleSelect
                disabled={!canShare}
                label={`What ${name} can do`}
                onChange={(role) =>
                  apply({ person: { personId: grant.person.id, role } })
                }
                role={grant.role}
              />
              {canShare ? (
                <RemoveButton
                  label={`Remove ${name}`}
                  onClick={() => apply({ removePerson: grant.person.id })}
                />
              ) : null}
            </li>
          );
        })}
        {sharing.teams.map((grant) => (
          <li
            className="flex min-w-0 items-center gap-3 py-1.5"
            key={grant.team.id}
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-muted-foreground/10 text-foreground/70">
              <IconUsersGroup aria-hidden className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-sm">{grant.team.name}</p>
              <p className="truncate text-muted-foreground text-xs">
                {grant.team.memberCount === 1
                  ? "1 person"
                  : `${grant.team.memberCount} people`}
              </p>
            </div>
            <RoleSelect
              disabled={!canShare}
              label={`What ${grant.team.name} can do`}
              onChange={(role) =>
                apply({ team: { teamId: grant.team.id, role } })
              }
              role={grant.role}
            />
            {canShare ? (
              <RemoveButton
                label={`Remove ${grant.team.name}`}
                onClick={() => apply({ removeTeam: grant.team.id })}
              />
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Where an outside invitation stands, as its row says it. */
function inviteState(status: string, expiresAt: string, now = Date.now()) {
  if (status === "accepted") return "Opened it with their code";
  if (status === "expired") return "Code expired";
  const days = Math.ceil((new Date(expiresAt).getTime() - now) / 86_400_000);
  if (days <= 0) return "Code expired";
  return days === 1 ? "Code expires tomorrow" : `Code expires in ${days} days`;
}

function Outside({
  sharing,
  apply,
}: {
  sharing: ArtifactSharing;
  apply: Apply;
}) {
  const id = useId();
  const [address, setAddress] = useState("");
  const [wrong, setWrong] = useState(false);
  const invite = useMutation(inviteToArtifactMutationOptions(queryClient));
  const allowed = policyAllows(sharing.policy.outsideInvites);
  if (!sharing.access.canShare) return null;
  if (!allowed && sharing.invites.length === 0) return null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const email = address.trim();
    if (!looksLikeAnAddress(email)) {
      setWrong(true);
      return;
    }
    invite.mutate(
      { artifactId: sharing.artifactId, email },
      { onSuccess: () => setAddress("") },
    );
    setWrong(false);
  };
  const made = invite.data;
  return (
    <section aria-labelledby={`${id}-label`} className="flex flex-col gap-2">
      <div>
        <h3 className="font-medium text-xs" id={`${id}-label`}>
          People outside the organization
        </h3>
        <p className="mt-0.5 text-muted-foreground text-xs">
          {allowed
            ? "They get an email with a code to open it. They can view it, not edit it."
            : "An admin turned off inviting people outside the organization."}
        </p>
      </div>
      {allowed ? (
        <form className="flex items-start gap-2" onSubmit={submit}>
          <div className="min-w-0 flex-1">
            <Input
              aria-describedby={wrong ? `${id}-wrong` : undefined}
              aria-invalid={wrong || undefined}
              aria-label="Email address"
              autoComplete="off"
              onChange={(event) => {
                setAddress(event.target.value);
                setWrong(false);
              }}
              placeholder="name@example.com"
              type="email"
              value={address}
            />
            {wrong ? (
              <p
                className="mt-1 text-destructive text-xs"
                id={`${id}-wrong`}
                role="alert"
              >
                Enter an email address, like name@example.com.
              </p>
            ) : null}
          </div>
          <Button
            disabled={invite.isPending || address.trim() === ""}
            type="submit"
            variant="outline"
          >
            {invite.isPending ? "Inviting…" : "Invite"}
          </Button>
        </form>
      ) : null}
      {invite.error ? (
        <p className="text-destructive text-xs" role="alert">
          {failureSaid(invite.error)}
        </p>
      ) : null}
      {made && !made.emailed ? (
        // Shown this once: the code is kept only as a hash.
        <div
          className="flex flex-col gap-1.5 rounded-md bg-muted p-3"
          role="status"
        >
          <p className="text-xs">
            OpenBot couldn't email {made.invite.email}. Send them this link
            yourself. It works once.
          </p>
          <LinkRow link={made.link} />
        </div>
      ) : null}
      {sharing.invites.length > 0 ? (
        <ul aria-label="Invited by email" className="flex flex-col">
          {sharing.invites.map((invite) => (
            <li
              className="flex min-w-0 items-center gap-3 py-1.5"
              key={invite.id}
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-muted-foreground/10 text-foreground/70">
                <IconMail aria-hidden className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-sm">{invite.email}</p>
                <p className="truncate text-muted-foreground text-xs">
                  Viewer · {inviteState(invite.status, invite.expiresAt)}
                </p>
              </div>
              <RemoveButton
                label={`Remove ${invite.email}`}
                onClick={() => apply({ removeInvite: invite.id })}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
