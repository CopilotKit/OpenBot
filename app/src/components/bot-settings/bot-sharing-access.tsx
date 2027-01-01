import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import {
  alreadyShared,
  grantRole,
  ROLES,
  roleWords,
  viaWords,
} from "@/components/bot-profile/bot-access";
import { OwnAccountsNotice } from "@/components/bot-profile/own-accounts-notice";
import {
  ASSIGN_TO,
  assignmentName,
  EVERYONE,
} from "@/components/bot-profile/sharing";
import {
  IconCrown,
  IconUser,
  IconUserCog,
  IconUserQuestion,
  IconUsersGroup,
} from "@/components/icons";
import { PeopleTypeahead } from "@/components/teams/people-typeahead";
import { TeamCombobox } from "@/components/teams/team-combobox";
import { useTeamsNamed } from "@/components/teams/use-teams";
import { Button } from "@/components/ui/button";
import type { AgentProfile } from "@/lib/agents/queries";
import type { BotAccess, BotViewerAccess } from "@/lib/api/generated/model";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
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
import { accessCheckWords } from "@/lib/bot-admin/viewer-words";
import { useViewerId } from "@/lib/bot-admin/use-viewer-id";
import { failureSaid } from "@/lib/load-failure";
import { personLabel } from "@/lib/people/deleted-user";
import {
  assignTeamBotMutationOptions,
  type TeamBot,
  teamBotsQueryOptions,
} from "@/lib/team-bots";
import {
  teamOfValue,
  teamPickerPagesQueryOptions,
  teamValue,
} from "@/lib/teams/queries";
import { queryClient } from "@/query-client";
import { ButtonRow, InfoRow } from "./rows";

/*
 * SHARING'S OWN ROWS BEYOND THE DESIGN'S THREE CHOICES, in the design's rows (bot-pages.tsx). Today's
 * Bot page draws the same reads and writes as its own sections (bot-profile/sharing.tsx and
 * bot-access.tsx); the panel once mounted those sections under the choices, so the page showed a
 * second, older block that said again who can use the Bot ("Only the owner" under "Only you"), listed
 * the people publishing reaches beside People and teams, and pointed at sections the panel doesn't
 * have ("Set by publishing it, below"). Here each control is drawn once, the design's way:
 *
 * - whose accounts its apps use, as the page's copy;
 * - Shared with (Bot Admin): the owner, Change owner, each person and team with one menu for their
 *   role that also takes their access away (as Google Drive and Notion do), and adding people or
 *   teams as a User or a Bot admin;
 * - Check someone's access (Bot Admin);
 * - Assigned to: who an admin pinned it for, removed and added by an admin, read by anyone else.
 *
 * Who can use it, publishing and the link are the choices' and People and teams' above, not said here.
 */
export function SharingAccess({ bot }: { bot: AgentProfile }) {
  const me = useQuery(currentUserQueryOptions()).data;
  const admin = isOrganizationAdmin(me?.role);
  const published = useQuery(teamBotsQueryOptions()).data?.find(
    (one) => one.botId === bot.id,
  );
  return (
    <>
      {/* Whose account its apps use for the people it reaches: its owner's and admins' to know. */}
      {bot.mine || admin ? (
        <OwnAccountsNotice botId={bot.id} className="bot-settings-copy" />
      ) : null}
      {bot.viewerAccess ? (
        <SharedWith botId={bot.id} viewer={bot.viewerAccess} />
      ) : null}
      {bot.viewerAccess?.canManageAccess ? (
        <CheckAccess botId={bot.id} />
      ) : null}
      {published && (admin || (published.assignedGroups ?? []).length > 0) ? (
        <Assigned admin={admin} published={published} />
      ) : null}
    </>
  );
}

/* ---------------------------------------------------------------------------------------------- */
/* Shared with                                                                                      */
/* ---------------------------------------------------------------------------------------------- */

/** What a person's role menu offers: the two roles, then taking their access away. */
const REMOVE = "remove";

function SharedWith({
  botId,
  viewer,
}: {
  botId: string;
  viewer: BotViewerAccess;
}) {
  const access = useQuery(botAccessQueryOptions(botId));
  const put = useMutation(putBotAccessGrantMutationOptions(queryClient));
  const remove = useMutation(deleteBotAccessGrantMutationOptions(queryClient));
  const busy = put.isPending || remove.isPending;
  const failure = put.error ?? remove.error;
  const you = useViewerId();
  const reset = () => {
    put.reset();
    remove.reset();
  };
  return (
    <div className="bot-settings-group" data-shared-with="">
      <h3 className="bot-settings-subhead">Shared with</h3>
      {access.isPending ? null : access.error ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(access.error)}
        </p>
      ) : (
        <>
          {access.data.owner ? (
            <Owner
              botId={botId}
              canTransfer={viewer.canTransferOwnership}
              owner={access.data.owner}
              you={access.data.owner.id === you}
            />
          ) : null}
          {access.data.grants.map((grant) => {
            const team = grant.principal.type === "team";
            const principal: BotPrincipal = {
              type: team ? "team" : "user",
              id: grant.principal.id,
            };
            const name = team
              ? (grant.principal.name ?? "A team")
              : personLabel(grant.principal);
            const title =
              !team && grant.principal.id === you ? `${name} (you)` : name;
            const sub = team
              ? `Team, ${grant.principal.memberCount ?? 0} ${grant.principal.memberCount === 1 ? "person" : "people"}`
              : (grant.principal.email ?? undefined);
            const role = grantRole(grant.role);
            const key = `${grant.principal.type}:${grant.principal.id}`;
            if (!viewer.canManageAccess)
              return (
                <InfoRow
                  icon={team ? IconUsersGroup : IconUser}
                  key={key}
                  sub={sub}
                  title={title}
                  value={ROLES[role]}
                />
              );
            return (
              <label className="bot-settings-select" data-grant="" key={key}>
                <span className="bot-settings-text">
                  <b>{title}</b>
                  {sub ? <em>{sub}</em> : null}
                </span>
                <select
                  aria-label={`Role for ${name}`}
                  disabled={busy}
                  onChange={(event) => {
                    reset();
                    const next = event.target.value;
                    if (next === REMOVE) remove.mutate({ botId, principal });
                    else if (next !== role)
                      put.mutate({ botId, principal, role: grantRole(next) });
                  }}
                  value={role}
                >
                  <option value="user">{ROLES.user}</option>
                  <option value="bot_admin">{ROLES.bot_admin}</option>
                  <option value={REMOVE}>Remove access</option>
                </select>
              </label>
            );
          })}
          {failure ? (
            <p className="bot-settings-refused" role="alert">
              {failureSaid(failure)}
            </p>
          ) : null}
          {viewer.canShare ? (
            <AddPeopleOrTeams
              access={access.data}
              busy={busy}
              onShare={(principal, role) => {
                reset();
                put.mutate({ botId, principal, role });
              }}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

/**
 * The owner: always full access, so no role to change and no way to take it away. Its owner or an
 * admin gives it to someone else in the organization with Change owner; the old owner stays on as a
 * Bot admin.
 */
function Owner({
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
  const stop = () => {
    setChoosing(false);
    setChosen(null);
    transfer.reset();
  };
  return (
    <>
      <InfoRow
        icon={IconCrown}
        sub={owner.email}
        title={you ? `${name} (you)` : name}
        value="Owner"
      />
      {canTransfer && !choosing ? (
        <ButtonRow
          chevron={false}
          icon={IconUserCog}
          onClick={() => setChoosing(true)}
          sub={`Give it to someone else. ${you ? "You stay" : `${name} stays`} on as a Bot admin.`}
          title="Change owner"
        />
      ) : null}
      {choosing ? (
        <div className="bot-settings-form" data-change-owner="">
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
            <p className="bot-settings-copy">
              {`${chosen.name} becomes the owner. ${you ? "You stay" : `${name} stays`} on as a Bot admin.`}
            </p>
          )}
          {transfer.error ? (
            <p className="bot-settings-refused" role="alert">
              {failureSaid(transfer.error)}
            </p>
          ) : null}
          <div className="bot-settings-actions">
            <Button
              className="bot-settings-act"
              onClick={stop}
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
                    { onSuccess: stop },
                  )
                }
                size="sm"
              >
                {transfer.isPending ? "Saving…" : "Make owner"}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}

/** Adding people or teams, each as a User or a Bot admin: the role first, then who. */
function AddPeopleOrTeams({
  access,
  busy,
  onShare,
}: {
  access: BotAccess;
  busy: boolean;
  onShare: (principal: BotPrincipal, role: BotGrantRole) => void;
}) {
  const id = useId();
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
    <div className="bot-settings-form" data-share-add="">
      <p className="bot-settings-label">Add people or teams</p>
      <label className="bot-settings-select">
        <span id={`${id}-as`}>Share as</span>
        <select
          aria-labelledby={`${id}-as`}
          disabled={busy}
          onChange={(event) => setRole(grantRole(event.target.value))}
          value={role}
        >
          <option value="user">{ROLES.user}</option>
          <option value="bot_admin">{ROLES.bot_admin}</option>
        </select>
      </label>
      <PeopleTypeahead
        autoFocus={false}
        label="People to share this Bot with"
        name="Add people or teams"
        onChoose={(person) => onShare({ type: "user", id: person.id }, role)}
        unavailable={(person) =>
          person.id === access.owner?.id
            ? "Owner"
            : shared.people.has(person.id)
              ? "Has access"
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
            if (team) onShare({ type: "team", id: team.id }, role);
          }}
          placeholder="Add a team"
          value={null}
        />
      ) : null}
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------- */
/* Check someone's access                                                                           */
/* ---------------------------------------------------------------------------------------------- */

/**
 * Pick a person and see every way the Bot reaches them (Owner, Team member, Shared directly), what
 * each gives, and the result, where the most permissive wins.
 */
function CheckAccess({ botId }: { botId: string }) {
  const [person, setPerson] = useState<{ id: string; name: string } | null>(
    null,
  );
  return (
    <div className="bot-settings-group" data-check-access="">
      <h3 className="bot-settings-subhead">Check someone's access</h3>
      <p className="bot-settings-copy">
        See what one person can do with this Bot, across every team they're in.
      </p>
      <div className="bot-settings-form">
        <PeopleTypeahead
          autoFocus={false}
          label="People to check"
          name="Name or email"
          onChoose={(chosen) =>
            setPerson({ id: chosen.id, name: personLabel(chosen) })
          }
          unavailable={() => null}
        />
      </div>
      {person ? <Checked botId={botId} person={person} /> : null}
    </div>
  );
}

function Checked({
  botId,
  person,
}: {
  botId: string;
  person: { id: string; name: string };
}) {
  const check = useQuery(checkBotAccessQueryOptions(botId, person.id));
  const said = accessCheckWords(person, useViewerId());
  if (check.isPending) return null;
  if (check.error)
    return (
      <p className="bot-settings-refused" role="alert">
        {failureSaid(check.error)}
      </p>
    );
  const { role, sources } = check.data;
  return (
    <section aria-label={said.region}>
      {role === null || sources.length === 0 ? (
        <InfoRow icon={IconUserQuestion} title={said.notShared} />
      ) : (
        <>
          {sources.map((via, index) => {
            const words = viaWords(via, said.person);
            return (
              <InfoRow
                icon={via.source === "team_member" ? IconUsersGroup : IconUser}
                key={`${via.source}:${via.team?.id ?? index}`}
                sub={words.how}
                title={words.who}
                value={roleWords(via.role)}
              />
            );
          })}
          <InfoRow
            icon={IconUserQuestion}
            sub="Most permissive wins"
            title={said.result}
            value={roleWords(role)}
          />
        </>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------------------------------------- */
/* Assigned to                                                                                      */
/* ---------------------------------------------------------------------------------------------- */

/**
 * Who an admin pinned the published Bot for, at the top of their Bots list: an admin removes one and
 * assigns another here; anyone else reads who it is assigned to.
 */
function Assigned({
  published,
  admin,
}: {
  published: TeamBot;
  admin: boolean;
}) {
  const assigned = published.assignedGroups ?? [];
  const named = useTeamsNamed(
    assigned.flatMap((value) => {
      const teamId = teamOfValue(value);
      return teamId === null ? [] : [teamId];
    }),
  );
  const remove = useMutation(assignTeamBotMutationOptions(queryClient));
  const [assigning, setAssigning] = useState(false);
  if (named.isPending) return null;
  return (
    <div className="bot-settings-group" data-assigned="">
      <h3 className="bot-settings-subhead">Assigned to</h3>
      {admin ? (
        <p className="bot-settings-copy">
          Pins this Bot at the top of the Bots list for everyone in a team, or
          for everyone in the organization.
        </p>
      ) : null}
      {remove.error ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(remove.error)}
        </p>
      ) : null}
      {assigned.length === 0 ? (
        <p className="bot-settings-copy" data-empty="">
          Not assigned to anyone
        </p>
      ) : null}
      {assigned.map((value) => {
        const name = assignmentName(value, named.byId);
        return (
          <InfoRow
            icon={IconUsersGroup}
            key={value}
            sub={admin ? undefined : "Assigned by an admin"}
            title={name}
          >
            {admin ? (
              <Button
                aria-label={`Remove ${name}`}
                className="bot-settings-act"
                disabled={remove.isPending}
                onClick={() =>
                  remove.mutate({
                    botId: published.botId,
                    group: value,
                    remove: true,
                  })
                }
                size="sm"
                variant="outline"
              >
                Remove
              </Button>
            ) : null}
          </InfoRow>
        );
      })}
      {admin && !assigning ? (
        <ButtonRow
          icon={IconUsersGroup}
          onClick={() => setAssigning(true)}
          title="Assign to a team or everyone"
        />
      ) : null}
      {admin && assigning ? (
        <AssignForm bot={published} onClose={() => setAssigning(false)} />
      ) : null}
    </div>
  );
}

/**
 * One team to pin this Bot for, or everyone in the organization, chosen in the page. What it already
 * has is left out; a team is found by searching the organization's teams (`TeamCombobox`).
 */
function AssignForm({ bot, onClose }: { bot: TeamBot; onClose: () => void }) {
  const id = useId();
  const assign = useMutation(assignTeamBotMutationOptions(queryClient));
  const taken = new Set(bot.assignedGroups ?? []);
  const kinds = taken.has(EVERYONE) ? { team: ASSIGN_TO.team } : ASSIGN_TO;
  const [kind, setKind] = useState<keyof typeof ASSIGN_TO | "">(
    taken.has(EVERYONE) ? "team" : "",
  );
  const [teamId, setTeamId] = useState<string | null>(null);
  const group =
    kind === "everyone"
      ? EVERYONE
      : kind === "team" && teamId !== null
        ? teamValue(teamId)
        : null;
  return (
    <form
      className="bot-settings-form"
      data-assign=""
      onSubmit={(event) => {
        event.preventDefault();
        if (group === null) return;
        assign.mutate({ botId: bot.botId, group }, { onSuccess: onClose });
      }}
    >
      <p className="bot-settings-copy">
        It's pinned at the top of their Bots list, and they can't hide it.
      </p>
      {taken.has(EVERYONE) ? null : (
        <label className="bot-settings-select">
          <span id={`${id}-to`}>Assign to</span>
          <select
            aria-labelledby={`${id}-to`}
            onChange={(event) => {
              const next = event.target.value;
              if (next === "everyone" || next === "team") setKind(next);
            }}
            value={kind}
          >
            <option disabled value="">
              Choose a team or everyone
            </option>
            {(Object.keys(kinds) as (keyof typeof kinds)[]).map((value) => (
              <option key={value} value={value}>
                {kinds[value]}
              </option>
            ))}
          </select>
        </label>
      )}
      {kind === "team" ? (
        <TeamCombobox
          className="w-full"
          label="Team"
          // A team it is already assigned to is not offered again.
          offer={(team) => !taken.has(teamValue(team.id))}
          onChange={(team) => setTeamId(team?.id ?? null)}
          value={teamId}
        />
      ) : null}
      {assign.error ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(assign.error)}
        </p>
      ) : null}
      <div className="bot-settings-actions">
        <Button onClick={onClose} size="sm" type="button" variant="outline">
          Cancel
        </Button>
        <Button
          disabled={group === null || assign.isPending}
          size="sm"
          type="submit"
        >
          Assign
        </Button>
      </div>
    </form>
  );
}
