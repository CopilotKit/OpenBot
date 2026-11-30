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
import { Switch } from "@/components/ui/switch";
import {
  type ArtifactRole,
  type ArtifactSharing,
  artifactSharingQueryOptions,
  changeArtifactSharingMutationOptions,
  type SharingChange,
} from "@/lib/artifacts/sharing-provisional";
import type { ArtifactVisibility } from "@/lib/artifacts/types";
import { failureSaid } from "@/lib/load-failure";
import { teamListQueryOptions } from "@/lib/teams/queries";
import { queryClient } from "@/query-client";

const AUDIENCES: Record<
  ArtifactVisibility,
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
    says: "Anyone with the link can view it, without signing in. It shows the artifact only, never the conversation.",
  },
};

const ROLES: Record<ArtifactRole, string> = {
  viewer: "Viewer",
  editor: "Editor",
};

/** A rough check, so a typo is caught before it is sent. The server checks properly. */
const looksLikeAnAddress = (text: string) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);

/**
 * Who can open an artifact, in one dialog: the link, who the link opens for (only people added,
 * everyone in the organization, or anyone), whether the link shows the newest version or one kept
 * where it is, the people and teams it is shared with as Viewer or Editor, and people outside the
 * organization invited by address. Every change takes effect at once; removing somebody ends their
 * access straight away.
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

function ShareBody({ artifactId }: { artifactId: string }) {
  const sharing = useQuery(artifactSharingQueryOptions(artifactId));
  const change = useMutation(changeArtifactSharingMutationOptions(queryClient));
  const apply = (next: Omit<SharingChange, "artifactId">) =>
    change.mutate({ artifactId, ...next } as SharingChange);

  return (
    <DialogBody className="mt-4 flex flex-col gap-5 overflow-y-auto">
      {sharing.isPending ? null : sharing.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(sharing.error)}
        </p>
      ) : (
        <>
          <LinkRow link={sharing.data.link} />
          <Audience apply={apply} sharing={sharing.data} />
          <SharedVersion apply={apply} sharing={sharing.data} />
          <PeopleAndTeams apply={apply} sharing={sharing.data} />
          <Outside
            apply={apply}
            pending={change.isPending}
            sharing={sharing.data}
          />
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

type Apply = (change: Omit<SharingChange, "artifactId">) => void;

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

function Audience({
  sharing,
  apply,
}: {
  sharing: ArtifactSharing;
  apply: Apply;
}) {
  const id = useId();
  const current = AUDIENCES[sharing.visibility] ?? AUDIENCES.private;
  const Icon = current.icon;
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
            disabled={!sharing.canShare}
            items={Object.fromEntries(
              Object.entries(AUDIENCES).map(([key, value]) => [
                key,
                value.label,
              ]),
            )}
            onValueChange={(value) => {
              if (value && value !== sharing.visibility)
                apply({ visibility: value as ArtifactVisibility });
            }}
            value={sharing.visibility}
          >
            <SelectTrigger aria-labelledby={`${id}-label`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(AUDIENCES) as ArtifactVisibility[]).map((value) => (
                <SelectItem
                  disabled={value === "public" && !sharing.publicLinksAllowed}
                  key={value}
                  value={value}
                >
                  {AUDIENCES[value].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-xs">{current.says}</p>
          {!sharing.publicLinksAllowed ? (
            <p className="text-muted-foreground text-xs">
              An admin turned off links anyone can open, so it can only be
              shared inside the organization.
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function SharedVersion({
  sharing,
  apply,
}: {
  sharing: ArtifactSharing;
  apply: Apply;
}) {
  const id = useId();
  const latest = sharing.sharedVersion === null;
  const versions = Array.from(
    { length: sharing.latestVersion },
    (_, index) => sharing.latestVersion - index,
  );
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <label className="min-w-0 text-sm" htmlFor={`${id}-latest`}>
          <span className="block font-medium text-xs">
            Always share the latest version
          </span>
          <span className="block text-muted-foreground text-xs">
            {latest
              ? "People with the link see each new version as it lands."
              : `People with the link see v${sharing.sharedVersion} until you change it.`}
          </span>
        </label>
        <Switch
          checked={latest}
          disabled={!sharing.canShare}
          id={`${id}-latest`}
          onCheckedChange={(checked) =>
            apply({ sharedVersion: checked ? null : sharing.latestVersion })
          }
        />
      </div>
      {latest ? null : (
        <div className="flex items-center gap-2">
          <label
            className="text-muted-foreground text-xs"
            htmlFor={`${id}-version`}
          >
            Sharing
          </label>
          <Select
            disabled={!sharing.canShare}
            items={Object.fromEntries(
              versions.map((one) => [String(one), `Version ${one}`]),
            )}
            onValueChange={(value) => {
              if (typeof value === "string")
                apply({ sharedVersion: Number(value) });
            }}
            value={String(sharing.sharedVersion)}
          >
            <SelectTrigger className="w-32" id={`${id}-version`} size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {versions.map((one) => (
                <SelectItem key={one} value={String(one)}>
                  Version {one}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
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
  role: ArtifactRole;
  disabled: boolean;
  onChange: (role: ArtifactRole) => void;
}) {
  return (
    <Select
      disabled={disabled}
      items={ROLES}
      onValueChange={(value) => {
        if (value === "viewer" || value === "editor") onChange(value);
      }}
      value={role}
    >
      <SelectTrigger aria-label={label} className="w-24" size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {(Object.keys(ROLES) as ArtifactRole[]).map((value) => (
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
  disabled,
  onClick,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      size="icon-sm"
      type="button"
      variant="ghost"
    >
      <IconX />
    </Button>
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
  const teams = useQuery({
    ...teamListQueryOptions(),
    enabled: sharing.canShare,
  });
  const added = new Set(sharing.people.map((person) => person.personId));
  const addedTeams = new Set(sharing.teams.map((team) => team.teamId));
  const offered = (teams.data?.teams ?? []).filter(
    (team) => !addedTeams.has(team.id),
  );
  const nobody = sharing.people.length === 0 && sharing.teams.length === 0;
  return (
    <section aria-labelledby={`${id}-label`} className="flex flex-col gap-2">
      <h3 className="font-medium text-xs" id={`${id}-label`}>
        People and teams
      </h3>
      {sharing.canShare ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
          <div className="min-w-0 flex-1">
            <PeopleTypeahead
              autoFocus={false}
              label="People to share it with"
              name="Add people"
              onChoose={(person) =>
                apply({ person: { personId: person.id, role: "viewer" } })
              }
              unavailable={(person) => (added.has(person.id) ? "Added" : null)}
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
              <SelectTrigger aria-label="Add a team" className="w-full sm:w-36">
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
      {nobody ? (
        <p className="text-muted-foreground text-xs">
          Nobody has been added yet.
        </p>
      ) : (
        <ul aria-label="Shared with" className="flex flex-col">
          {sharing.people.map((person) => {
            const name = person.name ?? person.email;
            return (
              <li
                className="flex min-w-0 items-center gap-3 py-1.5"
                key={person.personId}
              >
                <PersonAvatar person={person} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-sm">{name}</p>
                  {person.name ? (
                    <p className="truncate text-muted-foreground text-xs">
                      {person.email}
                    </p>
                  ) : null}
                </div>
                <RoleSelect
                  disabled={!sharing.canShare}
                  label={`What ${name} can do`}
                  onChange={(role) =>
                    apply({ person: { personId: person.personId, role } })
                  }
                  role={person.role}
                />
                {sharing.canShare ? (
                  <RemoveButton
                    disabled={false}
                    label={`Remove ${name}`}
                    onClick={() => apply({ removePerson: person.personId })}
                  />
                ) : null}
              </li>
            );
          })}
          {sharing.teams.map((team) => (
            <li
              className="flex min-w-0 items-center gap-3 py-1.5"
              key={team.teamId}
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-muted-foreground/10 text-foreground/70">
                <IconUsersGroup aria-hidden className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-sm">{team.name}</p>
                <p className="truncate text-muted-foreground text-xs">
                  {team.memberCount === 1
                    ? "1 person"
                    : `${team.memberCount} people`}
                </p>
              </div>
              <RoleSelect
                disabled={!sharing.canShare}
                label={`What ${team.name} can do`}
                onChange={(role) =>
                  apply({ team: { teamId: team.teamId, role } })
                }
                role={team.role}
              />
              {sharing.canShare ? (
                <RemoveButton
                  disabled={false}
                  label={`Remove ${team.name}`}
                  onClick={() => apply({ removeTeam: team.teamId })}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function expiresIn(iso: string, now = Date.now()): string {
  const days = Math.max(
    0,
    Math.ceil((new Date(iso).getTime() - now) / 86_400_000),
  );
  return days <= 0
    ? "Expired"
    : days === 1
      ? "Code expires tomorrow"
      : `Code expires in ${days} days`;
}

function Outside({
  sharing,
  apply,
  pending,
}: {
  sharing: ArtifactSharing;
  apply: Apply;
  pending: boolean;
}) {
  const id = useId();
  const [address, setAddress] = useState("");
  const [wrong, setWrong] = useState(false);
  if (!sharing.invitesAllowed && sharing.invites.length === 0) return null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const email = address.trim();
    if (!looksLikeAnAddress(email)) {
      setWrong(true);
      return;
    }
    apply({ invite: email });
    setAddress("");
    setWrong(false);
  };
  return (
    <section aria-labelledby={`${id}-label`} className="flex flex-col gap-2">
      <div>
        <h3 className="font-medium text-xs" id={`${id}-label`}>
          People outside the organization
        </h3>
        <p className="mt-0.5 text-muted-foreground text-xs">
          They get an email with a code to open it. They can view it, but not
          edit it.
        </p>
      </div>
      {sharing.canShare && sharing.invitesAllowed ? (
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
            disabled={pending || address.trim() === ""}
            type="submit"
            variant="outline"
          >
            Invite
          </Button>
        </form>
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
                  Viewer · {expiresIn(invite.expiresAt)}
                </p>
              </div>
              {sharing.canShare ? (
                <RemoveButton
                  disabled={false}
                  label={`Remove ${invite.email}`}
                  onClick={() => apply({ removeInvite: invite.id })}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
