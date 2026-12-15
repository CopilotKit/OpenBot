/**
 * An artifact's sharing as the screens read it: every open enum the API answers with (its
 * `x-extensible-enum`s) turned into one of the values this app knows, the way the spec says to read
 * a value it doesn't know. A newer server may add a value; the app then shows the safest reading of
 * it, never the raw word and never a crash (app/tests/tolerant-reader.test.ts holds the rule).
 */
import type {
  ArtifactSharing,
  ArtifactSharingPerson,
  ArtifactVisibilityChoice,
} from "@/lib/api/generated/model";

export type KnownVisibility = ArtifactVisibilityChoice;
export type KnownRole = "owner" | "editor" | "viewer";
export type KnownSource =
  | "owner"
  | "person"
  | "team"
  | "organization"
  | "public"
  | "invite";
export type KnownPolicy = "allowed" | "off" | "unavailable";
export type KnownInviteStatus = "pending" | "accepted" | "expired";

const VISIBILITIES: readonly KnownVisibility[] = [
  "private",
  "organization",
  "public",
];
const ROLES: readonly KnownRole[] = ["owner", "editor", "viewer"];
const SOURCES: readonly KnownSource[] = [
  "owner",
  "person",
  "team",
  "organization",
  "public",
  "invite",
];
const POLICIES: readonly KnownPolicy[] = ["allowed", "off", "unavailable"];
const INVITE_STATUSES: readonly KnownInviteStatus[] = [
  "pending",
  "accepted",
  "expired",
];

function oneOf<T extends string>(
  known: readonly T[],
  value: string,
  otherwise: T,
): T {
  return (known as readonly string[]).includes(value)
    ? (value as T)
    : otherwise;
}

/** Who an artifact is open to. One this app doesn't know is read as private, the narrowest. */
export const knownVisibility = (value: string): KnownVisibility =>
  oneOf(VISIBILITIES, value, "private");

/** A role. One this app doesn't know is read as viewer, the least it can do. */
export const knownRole = (value: string): KnownRole =>
  oneOf(ROLES, value, "viewer");

/** Where somebody's access comes from. One this app doesn't know is read as person. */
export const knownSource = (value: string): KnownSource =>
  oneOf(SOURCES, value, "person");

/** Whether the policy allows public links or outside invitations. Unknown is read as off. */
export const knownPolicy = (value: string): KnownPolicy =>
  oneOf(POLICIES, value, "off");

/** Where an outside invitation stands. Unknown is read as pending. */
export const knownInviteStatus = (value: string): KnownInviteStatus =>
  oneOf(INVITE_STATUSES, value, "pending");

/** A person's name as the Share dialog shows it: their name, or their address when they have none. */
export function personLabel(person: ArtifactSharingPerson): string {
  return person.name?.trim() || person.email;
}

/**
 * Who already has access a picker should not offer again, by id: the owner, and every person and
 * team the artifact is shared with. Choosing one of them would only change a role, which their own
 * row does.
 */
export function alreadyShared(sharing: ArtifactSharing): {
  people: ReadonlySet<string>;
  teams: ReadonlySet<string>;
} {
  return {
    people: new Set([
      sharing.owner.id,
      ...sharing.people.map((grant) => grant.person.id),
    ]),
    teams: new Set(sharing.teams.map((grant) => grant.team.id)),
  };
}

/** The audience choices, in the order the Share dialog lists them. */
export const AUDIENCE_ORDER: readonly KnownVisibility[] = [
  "private",
  "organization",
  "public",
];

/**
 * What one audience choice is called, and why it can't be chosen when it can't. Only public can be
 * held back: by the organization's policy, or by an OpenBot with no public address.
 */
export function audienceChoice(
  visibility: KnownVisibility,
  sharing: Pick<ArtifactSharing, "policy">,
  organizationName: string | undefined,
): { label: string; description: string; unavailable: string | null } {
  if (visibility === "private")
    return {
      label: "Only people with access",
      description: "Only you and the people and teams below can open it.",
      unavailable: null,
    };
  if (visibility === "organization")
    return {
      label: organizationName
        ? `Everyone in ${organizationName}`
        : "Everyone in the organization",
      description: "Everyone in the organization can view it.",
      unavailable: null,
    };
  const policy = knownPolicy(sharing.policy.publicLinks);
  return {
    label: "Anyone with the link",
    description: "Anyone with the link can view it, without signing in.",
    unavailable:
      policy === "allowed"
        ? null
        : policy === "unavailable"
          ? "This OpenBot has no public address for links."
          : "An admin turned off public links.",
  };
}

/**
 * Why this OpenBot can't reach anybody outside it, when it has no public address (the server says
 * public links are `unavailable`), or null when it has one. The Share dialog then offers neither
 * "Anyone with the link" nor invitations by email, and says this instead. OpenBot Desktop (the
 * personal edition) runs on the person's own computer; OpenBot Cloud is where sharing reaches anyone.
 */
export function noPublicAddress(
  sharing: Pick<ArtifactSharing, "policy">,
  edition: "team" | "personal" | undefined,
): string | null {
  if (knownPolicy(sharing.policy.publicLinks) !== "unavailable") return null;
  return edition === "personal"
    ? "This OpenBot runs only on your computer, so nobody else can open its links. To share with anyone, use OpenBot Cloud."
    : "This OpenBot has no public address, so people outside the organization can't open its links or be invited.";
}

/** Why outside people can't be invited, or null when they can. */
export function outsideInvitesUnavailable(
  sharing: Pick<ArtifactSharing, "policy">,
): string | null {
  const policy = knownPolicy(sharing.policy.outsideInvites);
  return policy === "allowed"
    ? null
    : policy === "unavailable"
      ? "This OpenBot can't invite people from outside the organization."
      : "An admin turned off invitations to people outside the organization.";
}
