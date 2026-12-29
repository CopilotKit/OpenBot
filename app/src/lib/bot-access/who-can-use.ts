import type { BotAccess } from "@/lib/api/generated/model";
import type { TeamBot } from "@/lib/team-bots";
import { teamOfValue } from "@/lib/teams/queries";

/**
 * Who can use a Bot, worked out once for every screen that says it: the Sharing tab, the Overview,
 * the Bot's page, the conversation's header and the cards in chat.
 *
 * A Bot reaches people four ways, kept in different places: its visibility (public), its publication
 * (to everyone, or to named people and teams), an admin's assignment of a published Bot, and being
 * shared with a person or team as a User or Bot admin. A screen that read one of them said "Only the
 * owner" about a Bot everyone in the organization was using. This only says who can use it: the
 * server decides who gets in.
 */

/** What a publication says of who it reaches. */
export type Publication = Pick<
  TeamBot,
  | "audience"
  | "visibleToTeam"
  | "people"
  | "groups"
  | "teams"
  | "assignedGroups"
>;

/** Everybody in the organization, as an assignment carries it. */
const EVERYONE = "*";

export type PublicationReach = {
  /** Why it is everyone's, or null when it isn't. */
  everyone: "published" | "assigned" | null;
  /** The people it is published to, by email. */
  people: string[];
  /** The teams it is published or assigned to, by id. */
  teams: string[];
  /** The directory groups it is published or assigned to. */
  groups: string[];
  /** It reaches named people and teams this reader isn't told: only its owner and admins are. */
  untold: boolean;
};

const NOBODY: PublicationReach = {
  everyone: null,
  people: [],
  teams: [],
  groups: [],
  untold: false,
};

/**
 * Who a publication lets use a Bot. Nobody while the server hides it from the people it is published
 * to, because it has no real name or no description yet (`visibleToTeam`).
 */
export function publicationReach(
  published: Publication | undefined,
): PublicationReach {
  if (!published?.visibleToTeam) return NOBODY;
  const assigned = published.assignedGroups ?? [];
  const named = assigned.filter((value) => value !== EVERYONE);
  return {
    everyone:
      published.audience === "team"
        ? "published"
        : assigned.includes(EVERYONE)
          ? "assigned"
          : null,
    people: [...new Set(published.people ?? [])],
    teams: [
      ...new Set([
        ...(published.teams ?? []),
        ...named.flatMap((value) => teamOfValue(value) ?? []),
      ]),
    ],
    groups: [
      ...new Set([
        ...(published.groups ?? []),
        ...named.filter((value) => teamOfValue(value) === null),
      ]),
    ],
    untold:
      published.audience === "people" &&
      published.people === undefined &&
      published.teams === undefined &&
      published.groups === undefined,
  };
}

/** Whether a publication's reach names anybody short of everyone. */
export const reachesSome = (reach: PublicationReach): boolean =>
  reach.untold ||
  reach.people.length + reach.teams.length + reach.groups.length > 0;

type Shared = Pick<BotAccess, "owner" | "grants" | "openToEveryone">;

/**
 * What a publication adds to the people and teams a Bot is shared with: each person, team and group
 * once, without its owner and without anyone who has a role on it already.
 */
export function alsoReached(
  access: Pick<Shared, "owner" | "grants">,
  published: Publication | undefined,
): Pick<PublicationReach, "people" | "teams" | "groups" | "untold"> {
  const reach = publicationReach(published);
  const emails = new Set(
    [
      access.owner?.email,
      ...access.grants.map((grant) => grant.principal.email),
    ].flatMap((email) => (email ? [email.toLowerCase()] : [])),
  );
  const teams = new Set(
    access.grants
      .filter((grant) => grant.principal.type === "team")
      .map((grant) => grant.principal.id),
  );
  return {
    people: reach.people.filter((email) => !emails.has(email.toLowerCase())),
    teams: reach.teams.filter((teamId) => !teams.has(teamId)),
    groups: reach.groups,
    untold: reach.untold,
  };
}

const plural = (count: number, one: string, many: string) =>
  count === 0 ? null : `${count} ${count === 1 ? one : many}`;

/**
 * Who can use a Bot in a line: "Everyone in the organization", "1 team, 3 people", or "Only the
 * owner" when nothing gives it to anyone else.
 */
export function whoCanUseIt(
  access: Shared,
  published: Publication | undefined,
): string {
  if (access.openToEveryone || publicationReach(published).everyone)
    return "Everyone in the organization";
  const also = alsoReached(access, published);
  // Published to people and teams this reader isn't told, so there is no count to give.
  if (also.untold) return "Specific people and teams";
  const teams = access.grants.filter(
    (grant) => grant.principal.type === "team",
  ).length;
  const parts = [
    plural(teams + also.teams.length, "team", "teams"),
    plural(
      access.grants.length - teams + also.people.length,
      "person",
      "people",
    ),
    plural(also.groups.length, "group", "groups"),
  ].filter((part) => part !== null);
  return parts.length === 0 ? "Only the owner" : parts.join(", ");
}
