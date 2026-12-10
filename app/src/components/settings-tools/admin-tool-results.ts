/**
 * What the settings MCP's admin write tools answer with (`update_organization_settings`,
 * `manage_people`, `manage_teams`): the structured result each tool's output schema describes, and
 * the same shape as the preview its approval card shows before anything is written.
 *
 * Everything a card draws is in it, so the card reads the same live and after a reload, and makes
 * no second request. Read tolerantly: a field this app doesn't know is ignored, and a result that
 * isn't one of these is not drawn as one ({@link adminResultOf}).
 */

export type ChangeLine = {
  /** What changed, as the Admin screens name it. */
  label: string;
  /** How it read before. Null when it didn't exist. */
  before: string | null;
  /** How it reads now. Null when it was removed. */
  after: string | null;
};

export type AffectedPerson = {
  name: string;
  email: string;
  effect?: "gains" | "loses" | "changes" | "joins" | "leaves";
};

export type Affected = {
  summary: string;
  count: number;
  /** At most 12; the rest are counted in `count`. */
  people: AffectedPerson[];
};

export type AdminScreen = { label: string; path: string };

/** What a change does and who it reaches: the part of a result the approval card shows too. */
export type ChangeView = {
  summary: string;
  changes: ChangeLine[];
  affected: Affected;
};

type Common = ChangeView & {
  organization: string;
  screens: AdminScreen[];
};

export type OrganizationSettingsResult = Common & {
  kind: "organization_settings";
};

export type PeopleResult = Common & {
  kind: "people";
  action: "invite" | "change_role" | "remove" | "cancel_invitation";
  /** Who the change is about. Always there from a server that knows the change; read as optional. */
  person?: { name: string; email: string; role: "admin" | "member" | null };
  delivery?: "emailed" | "link";
  /** The invitation made, for its link. */
  invitationId?: string;
};

export type TeamsResult = Common & {
  kind: "teams";
  action:
    | "create"
    | "rename"
    | "move"
    | "add_member"
    | "remove_member"
    | "leave"
    | "delete";
  team: {
    id: string | null;
    name: string;
    parent: string | null;
    memberCount: number;
  };
};

/** `set_managed_updates`: Intelligence's update switch, turned on or off (platform mode). */
export type ManagedUpdatesResult = Common & {
  kind: "managed_updates";
  upgrades: "on" | "off";
  /** Off stops security fixes too. */
  securityFixesBlocked: boolean;
};

export type AdminToolResult =
  | OrganizationSettingsResult
  | PeopleResult
  | TeamsResult
  | ManagedUpdatesResult;

/** A member as the Members list on Organization settings shows them. */
export type ListedMember = {
  name: string;
  email: string;
  role: "owner" | "admin" | "member";
};

/** An invitation nobody has accepted, as the Invitations list shows it. */
export type ListedInvitation = {
  email: string;
  role: "admin" | "member";
  status: string;
  /** Who sent it, by name or address. */
  invitedBy: string;
  expiresAt: string;
};

/**
 * One page of `manage_people`'s lists: the members, or the invitations waiting. A read, so it carries
 * no change: what it found, the search it was asked, and whether there's another page.
 */
export type PeopleListResult = {
  kind: "people";
  action: "list_members" | "list_invitations";
  organization: string;
  screens: AdminScreen[];
  members: ListedMember[];
  invitations: ListedInvitation[];
  search: string | null;
  /** Set when there is another page. */
  nextCursor: string | null;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const ROLES = new Set(["owner", "admin", "member"]);

/** A list read, drawn by its own path: it has no summary, so it is never read as a change. */
function peopleListOf(
  parsed: Record<string, unknown>,
): PeopleListResult | undefined {
  const action = parsed.action;
  if (action !== "list_members" && action !== "list_invitations")
    return undefined;
  const rows = (value: unknown) =>
    Array.isArray(value) ? value.filter(isObject) : [];
  return {
    kind: "people",
    action,
    organization:
      typeof parsed.organization === "string" ? parsed.organization : "",
    screens: Array.isArray(parsed.screens)
      ? (parsed.screens as AdminScreen[])
      : [],
    members: rows(parsed.members).flatMap((one): ListedMember[] =>
      typeof one.email === "string"
        ? [
            {
              name: typeof one.name === "string" ? one.name : one.email,
              email: one.email,
              // A role a newer server sends that this app doesn't know reads as the least it could be.
              role: ROLES.has(String(one.role))
                ? (one.role as ListedMember["role"])
                : "member",
            },
          ]
        : [],
    ),
    invitations: rows(parsed.invitations).flatMap((one): ListedInvitation[] =>
      typeof one.email === "string"
        ? [
            {
              email: one.email,
              role: one.role === "admin" ? "admin" : "member",
              status: typeof one.status === "string" ? one.status : "",
              invitedBy: typeof one.invitedBy === "string" ? one.invitedBy : "",
              expiresAt: typeof one.expiresAt === "string" ? one.expiresAt : "",
            },
          ]
        : [],
    ),
    search:
      typeof parsed.search === "string" && parsed.search.trim()
        ? parsed.search.trim()
        : null,
    nextCursor:
      typeof parsed.nextCursor === "string" && parsed.nextCursor
        ? parsed.nextCursor
        : null,
  };
}

/**
 * The result, when `value` is one: an object, or the JSON text of one, as a tool result arrives in
 * the transcript. Anything else is undefined and the card's caller draws its fallback. A list of
 * `manage_people`'s has no change in it, and is read as the list it is.
 */
export function adminResultOf(
  value: unknown,
): AdminToolResult | PeopleListResult | undefined {
  const parsed = objectOf(value);
  if (!parsed) return undefined;
  const kind = parsed.kind;
  if (
    kind !== "organization_settings" &&
    kind !== "people" &&
    kind !== "teams" &&
    kind !== "managed_updates"
  )
    return undefined;
  if (kind === "people") {
    const list = peopleListOf(parsed);
    if (list) return list;
  }
  const view = changeViewOf(parsed);
  if (!view) return undefined;
  return {
    ...(parsed as unknown as AdminToolResult),
    ...view,
    screens: Array.isArray(parsed.screens)
      ? (parsed.screens as AdminScreen[])
      : [],
  };
}

/** An object, or the JSON text of one, as a tool result arrives in the transcript. */
function objectOf(value: unknown): Record<string, unknown> | undefined {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return undefined;
    }
  }
  return isObject(parsed) ? parsed : undefined;
}

const EFFECTS = new Set(["gains", "loses", "changes", "joins", "leaves"]);

/**
 * What a change does and who it reaches, from a result or from the preview the approval card is
 * given. Who it reaches may be a sentence alone, from a tool that names nobody.
 */
export function changeViewOf(value: unknown): ChangeView | undefined {
  const parsed = objectOf(value);
  if (!parsed || typeof parsed.summary !== "string") return undefined;
  const changes = Array.isArray(parsed.changes)
    ? parsed.changes.filter(
        (line): line is ChangeLine =>
          isObject(line) && typeof line.label === "string",
      )
    : [];
  const raw = parsed.affected;
  const affected: Affected =
    typeof raw === "string"
      ? { summary: raw, count: 0, people: [] }
      : isObject(raw) && typeof raw.summary === "string"
        ? {
            summary: raw.summary,
            count: typeof raw.count === "number" ? raw.count : 0,
            people: (Array.isArray(raw.people) ? raw.people : [])
              .filter(
                (one): one is AffectedPerson =>
                  isObject(one) &&
                  typeof one.name === "string" &&
                  typeof one.email === "string",
              )
              .map((one) => ({
                name: one.name,
                email: one.email,
                // An effect this app doesn't know is drawn as none.
                ...(one.effect && EFFECTS.has(one.effect)
                  ? { effect: one.effect }
                  : {}),
              })),
          }
        : { summary: "", count: 0, people: [] };
  return { summary: parsed.summary, changes, affected };
}
