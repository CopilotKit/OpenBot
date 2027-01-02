import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode, useState } from "react";
import { IconUser, IconUsersGroup } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { PeopleTypeahead } from "@/components/teams/people-typeahead";
import { TeamCombobox } from "@/components/teams/team-combobox";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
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
  BotAccess,
  BotAccessCheck,
  BotAccessVia,
  BotViewerAccess,
} from "@/lib/api/generated/model";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  type BotGrantRole,
  type BotPrincipal,
  deleteBotAccessGrantMutationOptions,
  putBotAccessGrantMutationOptions,
  transferBotOwnershipMutationOptions,
} from "@/lib/bot-access/mutations";
import {
  botAccessQueryOptions,
  checkBotAccessQueryOptions,
} from "@/lib/bot-access/queries";
import {
  alsoReached,
  publicationReach,
  whoCanUseIt,
} from "@/lib/bot-access/who-can-use";
import { useViewerId } from "@/lib/bot-admin/use-viewer-id";
import {
  accessCheckWords,
  type NamedPerson,
} from "@/lib/bot-admin/viewer-words";
import { failureSaid } from "@/lib/load-failure";
import { personLabel } from "@/lib/people/deleted-user";
import type { TeamBot } from "@/lib/team-bots";
import {
  type TeamSummary,
  teamPickerPagesQueryOptions,
} from "@/lib/teams/queries";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

/** The two roles a person or team is given, as a person reads them. */
export const ROLES: Record<BotGrantRole, string> = {
  user: "User",
  bot_admin: "Bot admin",
};

/** Any role, the owner's included, as a person reads it. */
export function roleWords(role: string | null | undefined): string {
  if (role === "owner") return "Owner";
  if (role === "bot_admin") return "Bot admin";
  return "User";
}

/** A grant's role as one of the two a grant can have; anything else reads as User. */
export function grantRole(role: string): BotGrantRole {
  return role === "bot_admin" ? "bot_admin" : "user";
}

/**
 * Who a Bot is shared with (Bot Admin): its owner, locked, then each person and team it is shared
 * with as a User or a Bot admin. Whoever may share it adds people and teams; whoever may manage its
 * access changes their role or takes it away; its owner or an admin gives it to someone else. Every
 * verdict is the server's (`viewerAccess`); the screen only draws it.
 *
 * The line at the top is everyone who can use it, publishing included, and the rows under it are the
 * same people and teams, each saying what gives it to them.
 */
export function SharedWithSection({
  botId,
  viewer,
  isPublic,
  published,
  teams,
}: {
  botId: string;
  viewer: BotViewerAccess;
  isPublic: boolean;
  published: TeamBot | undefined;
  /** The teams it is published and assigned to, by id: null for one deleted since. */
  teams: ReadonlyMap<string, TeamSummary | null>;
}) {
  const access = useQuery(botAccessQueryOptions(botId));
  const put = useMutation(putBotAccessGrantMutationOptions(queryClient));
  const remove = useMutation(deleteBotAccessGrantMutationOptions(queryClient));
  const busy = put.isPending || remove.isPending;
  const failure = put.error ?? remove.error;
  return (
    <PageSection
      description={
        access.data ? whoCanUseIt(access.data, published) : undefined
      }
      title="Shared with"
    >
      {access.isPending ? (
        <NotReadYet
          className="mt-2"
          loading="Loading who this Bot is shared with"
          read={access}
          rows={2}
          said="Couldn't load who this Bot is shared with. Try again in a moment."
        />
      ) : access.error ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {failureSaid(access.error)}
        </p>
      ) : (
        <div className="mt-2 flex flex-col gap-3">
          {viewer.canShare ? (
            <AddPeopleOrTeams
              access={access.data}
              busy={busy}
              onShare={(principal, role) =>
                put.mutate({ botId, principal, role })
              }
            />
          ) : null}
          {failure ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(failure)}
            </p>
          ) : null}
          <SharedWithRows
            access={access.data}
            busy={busy}
            isPublic={isPublic}
            onRemove={(principal) => remove.mutate({ botId, principal })}
            onRole={(principal, role) => put.mutate({ botId, principal, role })}
            published={published}
            teams={teams}
            viewer={viewer}
          />
        </div>
      )}
    </PageSection>
  );
}

export function alreadyShared(access: BotAccess) {
  return {
    people: new Set(
      access.grants
        .filter((grant) => grant.principal.type === "user")
        .map((grant) => grant.principal.id),
    ),
    teams: new Set(
      access.grants
        .filter((grant) => grant.principal.type === "team")
        .map((grant) => grant.principal.id),
    ),
  };
}

/** "Add people or teams": pick a person or a team, as a User or a Bot admin. */
function AddPeopleOrTeams({
  access,
  busy,
  onShare,
}: {
  access: BotAccess;
  busy: boolean;
  onShare: (principal: BotPrincipal, role: BotGrantRole) => void;
}) {
  const [role, setRole] = useState<BotGrantRole>("user");
  const shared = alreadyShared(access);
  // The first short page of teams says whether there is one to add: the picker searches the rest.
  const firstPage = useInfiniteQuery(teamPickerPagesQueryOptions()).data
    ?.pages[0];
  const offerTeams = Boolean(
    firstPage &&
      (firstPage.nextCursor ||
        firstPage.teams.some((team) => !shared.teams.has(team.id))),
  );
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <div className="min-w-0 flex-1">
          <PeopleTypeahead
            autoFocus={false}
            label="People to share this Bot with"
            name="Add people or teams"
            onChoose={(person) =>
              onShare({ type: "user", id: person.id }, role)
            }
            unavailable={(person) =>
              person.id === access.owner?.id
                ? "Owner"
                : shared.people.has(person.id)
                  ? "Has access"
                  : null
            }
          />
        </div>
        <Select
          items={ROLES}
          onValueChange={(value) => setRole(grantRole(String(value)))}
          value={role}
        >
          <SelectTrigger aria-label="Share as" size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value="user">User</SelectItem>
            <SelectItem value="bot_admin">Bot admin</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {offerTeams ? (
        <TeamCombobox
          className="w-full"
          disabled={busy}
          label="Add a team"
          offer={(team) => !shared.teams.has(team.id)}
          onChange={(team) => {
            if (team) onShare({ type: "team", id: team.id }, role);
          }}
          placeholder="Add a team"
          value={null}
        />
      ) : null}
    </div>
  );
}

/** Why everyone in the organization can use it, on their row. */
function everyoneNote(isPublic: boolean, published: TeamBot | undefined) {
  switch (publicationReach(published).everyone) {
    case "published":
      return "Set by publishing it, below";
    case "assigned":
      return "Assigned to everyone by an admin";
    default:
      return isPublic ? "Set by its visibility, in Setup" : "Open to everyone";
  }
}

/** One that publishing it gives it to: read here, changed where it is published. */
function PublishedRow({
  icon,
  name,
  note,
}: {
  icon: ReactNode;
  name: string;
  note: string;
}) {
  return (
    <>
      <Separator />
      <Item size="sm">
        <ItemMedia variant="icon">{icon}</ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="w-auto [overflow-wrap:anywhere]">
            {name}
          </ItemTitle>
          <ItemDescription>{note}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <span className="text-muted-foreground text-sm">User</span>
        </ItemActions>
      </Item>
    </>
  );
}

/** Everyone publishing it gives it to, besides whoever has a role on it above. */
function PublishedRows({
  access,
  isPublic,
  published,
  teams,
}: {
  access: BotAccess;
  isPublic: boolean;
  published: TeamBot | undefined;
  teams: ReadonlyMap<string, TeamSummary | null>;
}) {
  const also = alsoReached(access, published);
  const byPublishing = (listed: readonly string[] | undefined, one: string) =>
    listed?.includes(one)
      ? "Set by publishing it, below"
      : "Assigned by an admin";
  return (
    <>
      {also.teams.map((teamId) => (
        <PublishedRow
          icon={<IconUsersGroup />}
          key={`team:${teamId}`}
          name={teams.get(teamId)?.name ?? "A team"}
          note={byPublishing(published?.teams, teamId)}
        />
      ))}
      {also.people.map((email) => (
        <PublishedRow
          icon={<IconUser />}
          key={`person:${email}`}
          name={email}
          note="Set by publishing it, below"
        />
      ))}
      {also.groups.map((group) => (
        <PublishedRow
          icon={<IconUsersGroup />}
          key={`group:${group}`}
          name={`Group ${group}`}
          note={byPublishing(published?.groups, group)}
        />
      ))}
      {also.untold ? (
        <PublishedRow
          icon={<IconUsersGroup />}
          name="Specific people and teams"
          note="Set by publishing it, below"
        />
      ) : null}
      {access.openToEveryone || publicationReach(published).everyone ? (
        <PublishedRow
          icon={<IconUsersGroup />}
          name="Everyone in the organization"
          note={everyoneNote(isPublic, published)}
        />
      ) : null}
    </>
  );
}

/** The owner's row, locked, then a row for each person and team, then whoever publishing it adds. */
function SharedWithRows({
  access,
  isPublic,
  published,
  teams,
  viewer,
  busy,
  onRole,
  onRemove,
}: {
  access: BotAccess;
  isPublic: boolean;
  published: TeamBot | undefined;
  teams: ReadonlyMap<string, TeamSummary | null>;
  viewer: BotViewerAccess;
  busy: boolean;
  onRole: (principal: BotPrincipal, role: BotGrantRole) => void;
  onRemove: (principal: BotPrincipal) => void;
}) {
  const me = useQuery(currentUserQueryOptions()).data;
  const you = (id: string) => id === me?.id;
  return (
    <PageRows>
      {access.owner ? (
        <OwnerRow
          botId={access.botId}
          canTransfer={viewer.canTransferOwnership}
          owner={access.owner}
          you={you(access.owner.id)}
        />
      ) : null}
      {access.grants.map((grant) => {
        const team = grant.principal.type === "team";
        const principal: BotPrincipal = {
          type: team ? "team" : "user",
          id: grant.principal.id,
        };
        const name = team
          ? (grant.principal.name ?? "A team")
          : personLabel(grant.principal);
        const role = grantRole(grant.role);
        return (
          <Fragment key={`${grant.principal.type}:${grant.principal.id}`}>
            <Separator />
            <Item data-row="grant" size="sm">
              <ItemMedia variant={team ? "icon" : "default"}>
                {team ? (
                  <IconUsersGroup />
                ) : (
                  <PersonAvatar
                    person={{
                      name: grant.principal.name,
                      email: grant.principal.email ?? "",
                      image: grant.principal.image ?? null,
                    }}
                  />
                )}
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="w-auto [overflow-wrap:anywhere]">
                  {!team && you(grant.principal.id) ? `${name} (you)` : name}
                </ItemTitle>
                <ItemDescription>
                  {team
                    ? `Team, ${grant.principal.memberCount ?? 0} ${grant.principal.memberCount === 1 ? "person" : "people"}`
                    : grant.principal.email}
                </ItemDescription>
              </ItemContent>
              <ItemActions className="flex-wrap justify-end">
                {viewer.canManageAccess ? (
                  <>
                    <Select
                      disabled={busy}
                      items={ROLES}
                      onValueChange={(value) => {
                        const next = grantRole(String(value));
                        if (next !== role) onRole(principal, next);
                      }}
                      value={role}
                    >
                      <SelectTrigger aria-label={`Role for ${name}`} size="sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent align="end">
                        <SelectItem value="user">User</SelectItem>
                        <SelectItem value="bot_admin">Bot admin</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      aria-label={`Remove access for ${name}`}
                      disabled={busy}
                      onClick={() => onRemove(principal)}
                      size="sm"
                      variant="outline"
                    >
                      Remove access
                    </Button>
                  </>
                ) : (
                  <span className="text-muted-foreground text-sm">
                    {ROLES[role]}
                  </span>
                )}
              </ItemActions>
            </Item>
          </Fragment>
        );
      })}
      <PublishedRows
        access={access}
        isPublic={isPublic}
        published={published}
        teams={teams}
      />
    </PageRows>
  );
}

/**
 * The owner: always full access, so no role to change and no way to take it away. Its owner or an
 * admin can give it to someone else in the organization; the old owner stays on as a Bot admin.
 */
function OwnerRow({
  botId,
  owner,
  you,
  canTransfer,
}: {
  botId: string;
  owner: NonNullable<BotAccess["owner"]>;
  you: boolean;
  canTransfer: boolean;
}) {
  const [choosing, setChoosing] = useState(false);
  const [chosen, setChosen] = useState<{ id: string; name: string } | null>(
    null,
  );
  const transfer = useMutation(
    transferBotOwnershipMutationOptions(queryClient),
  );
  const name = personLabel(owner);
  return (
    <Item data-row="owner" size="sm">
      <ItemMedia>
        <PersonAvatar person={owner} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="w-auto [overflow-wrap:anywhere]">
          {you ? `${name} (you)` : name}
        </ItemTitle>
        <ItemDescription>{owner.email}</ItemDescription>
      </ItemContent>
      <ItemActions className="flex-wrap justify-end">
        <span className="text-muted-foreground text-sm">Owner</span>
        {canTransfer && !choosing ? (
          <Button onClick={() => setChoosing(true)} size="sm" variant="outline">
            Change owner
          </Button>
        ) : null}
      </ItemActions>
      {choosing ? (
        <ItemFooter className="flex-col items-stretch gap-2">
          {chosen === null ? (
            <PeopleTypeahead
              label="People to make the owner"
              name="New owner's name or email"
              onChoose={(person) =>
                setChosen({ id: person.id, name: personLabel(person) })
              }
              unavailable={(person) =>
                person.id === owner.id ? "Owner" : null
              }
            />
          ) : (
            <p className="text-sm">
              {`${chosen.name} becomes the owner. ${you ? "You stay" : `${name} stays`} on as a Bot admin.`}
            </p>
          )}
          {transfer.error ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(transfer.error)}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button
              onClick={() => {
                setChoosing(false);
                setChosen(null);
                transfer.reset();
              }}
              size="sm"
              variant="outline"
            >
              Cancel
            </Button>
            {chosen ? (
              <Button
                disabled={transfer.isPending}
                onClick={() =>
                  transfer.mutate(
                    { botId, userId: chosen.id },
                    {
                      onSuccess: () => {
                        setChoosing(false);
                        setChosen(null);
                      },
                    },
                  )
                }
                size="sm"
              >
                {transfer.isPending ? "Saving…" : "Make owner"}
              </Button>
            ) : null}
          </div>
        </ItemFooter>
      ) : null}
    </Item>
  );
}

/** Where one way of reaching a Bot comes from, as a person reads it. */
export function viaWords(via: BotAccessVia, personName: string) {
  switch (via.source) {
    case "owner":
      return { who: personName, how: "Owner" };
    case "team_member":
      return { who: via.team?.name ?? "A group", how: "Team member" };
    case "everyone":
      return { who: "Everyone in the organization", how: "Open to everyone" };
    default:
      return { who: personName, how: "Shared directly" };
  }
}

/**
 * "Check someone's access": pick a person and see every way the Bot reaches them (Owner, Team member,
 * Shared directly), what each gives, and the result, where the most permissive wins. Folders never
 * give access, so they are never a source.
 */
export function CheckAccessSection({ botId }: { botId: string }) {
  const [person, setPerson] = useState<{ id: string; name: string } | null>(
    null,
  );
  return (
    <PageSection
      description="See what one person can do with this Bot, across every team they're in."
      title="Check someone's access"
    >
      <div className="mt-2 flex flex-col gap-3">
        <PeopleTypeahead
          autoFocus={false}
          label="People to check"
          name="Name or email"
          onChoose={(chosen) =>
            setPerson({ id: chosen.id, name: personLabel(chosen) })
          }
          unavailable={() => null}
        />
        {person ? <AccessCheck botId={botId} person={person} /> : null}
      </div>
    </PageSection>
  );
}

function AccessCheck({
  botId,
  person,
}: {
  botId: string;
  person: { id: string; name: string };
}) {
  const check = useQuery(checkBotAccessQueryOptions(botId, person.id));
  if (check.isPending)
    return (
      <NotReadYet
        loading="Checking their access"
        read={check}
        rows={2}
        said="Couldn't check their access. Try again in a moment."
      />
    );
  if (check.error)
    return (
      <p className="text-destructive text-sm" role="alert">
        {failureSaid(check.error)}
      </p>
    );
  return <AccessCheckRows check={check.data} person={person} />;
}

export function AccessCheckRows({
  check,
  person,
}: {
  check: BotAccessCheck;
  person: NamedPerson;
}) {
  const words = accessCheckWords(person, useViewerId());
  return (
    <section aria-label={words.region}>
      <CheckRows check={check} words={words} />
    </section>
  );
}

function CheckRows({
  check,
  words: said,
}: {
  check: BotAccessCheck;
  words: ReturnType<typeof accessCheckWords>;
}) {
  if (check.role === null || check.sources.length === 0) {
    return (
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>{said.notShared}</ItemTitle>
          </ItemContent>
        </Item>
      </PageRows>
    );
  }
  return (
    <PageRows>
      {check.sources.map((via, index) => {
        const words = viaWords(via, said.person);
        return (
          <Fragment key={`${via.source}:${via.team?.id ?? index}`}>
            {index > 0 ? <Separator /> : null}
            <Item data-source={via.source} size="sm">
              <ItemContent className="min-w-0">
                <ItemTitle className="w-auto [overflow-wrap:anywhere]">
                  {words.who}
                </ItemTitle>
                <ItemDescription>{words.how}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <span className="text-muted-foreground text-sm">
                  {roleWords(via.role)}
                </span>
              </ItemActions>
            </Item>
          </Fragment>
        );
      })}
      <Separator />
      <Item size="sm">
        <ItemContent>
          <ItemTitle>{said.result}</ItemTitle>
          <ItemDescription>Most permissive wins</ItemDescription>
        </ItemContent>
        <ItemActions>
          <span className="font-medium text-sm">{roleWords(check.role)}</span>
        </ItemActions>
      </Item>
    </PageRows>
  );
}
