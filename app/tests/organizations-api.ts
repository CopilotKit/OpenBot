import type { OrganizationMember } from "@/lib/api/generated/model";

/**
 * An organization's members as the API answers them (listOrganizationMembers and
 * readOrganizationMembers, api/openapi/organizations.yaml), for a test that fakes `fetch` by hand:
 * at `/api/v2/organizations/default/members`, `limit` from 1 to 100 (50 when none is given), `role`
 * (owner, admin or member, separated by commas or repeated) narrowing it, a `nextCursor` while more
 * remain and null on the last page; and at `/members/read`, the members among the ids in the body,
 * at most 100.
 */

/**
 * The Response a real `fetch` returns. Read before any test registers happy-dom, as each test file
 * that needs it does at its top.
 */
const NativeResponse = globalThis.Response;

export const MEMBERS_PATH = "/api/v2/organizations/default/members";
export const MEMBERS_READ_PATH = `${MEMBERS_PATH}/read`;

/** One member, by name and address, with the role a test gives them. Override any field. */
export function organizationMember(
  name: string | null,
  email: string,
  role: "owner" | "admin" | "member" | string,
  overrides: Partial<OrganizationMember> = {},
): OrganizationMember {
  return {
    id: `usr_${email.split("@")[0]}`,
    email,
    name,
    image: null,
    role,
    joinedAt: "2026-11-01T09:00:00.000Z",
    removable: role !== "owner",
    assignableRoles: [],
    ...overrides,
  };
}

function invalid(detail: string): Response {
  return NativeResponse.json(
    {
      type: "https://open.bot/errors/validation-error",
      title: "Request validation failed.",
      status: 400,
      detail,
      code: "VALIDATION_ERROR",
    },
    { status: 400, headers: { "content-type": "application/problem+json" } },
  );
}

/** The role the server reads a member as: theirs when it is one of the three, a member's otherwise. */
const roleOf = (member: OrganizationMember) =>
  ["owner", "admin", "member"].includes(member.role) ? member.role : "member";

/**
 * One page of `members` for the request at `url`, as the API pages it. The cursor is where the next
 * page starts; one this list didn't give out is the API's 400. With `role`, only those with one of
 * the roles named, as the server answers; `older` answers as an OpenBot from before the role filter,
 * which ignores it and lists everybody.
 */
export function membersResponse(
  url: string,
  members: readonly OrganizationMember[],
  { older = false }: { older?: boolean } = {},
): Response {
  const query = new URL(url, "http://127.0.0.1").searchParams;
  const limit = Number(query.get("limit") ?? "50");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    return invalid("limit must be from 1 to 100.");
  const roles = query
    .getAll("role")
    .flatMap((value) => value.split(","))
    .filter(Boolean);
  if (
    !older &&
    roles.some((role) => !["owner", "admin", "member"].includes(role))
  )
    return invalid("role is owner, admin or member, separated by commas.");
  const listed =
    older || roles.length === 0
      ? members
      : members.filter((member) => roles.includes(roleOf(member)));
  const cursor = query.get("cursor");
  const start = cursor === null ? 0 : Number(cursor);
  const end = start + limit;
  return NativeResponse.json({
    members: listed.slice(start, end),
    nextCursor: end < listed.length ? String(end) : null,
  });
}

/**
 * readOrganizationMembers: the members among the ids in `body`, in the order they joined, at most a
 * hundred asked for; a request with no Idempotency-Key is refused, as every write is.
 */
export function membersReadResponse(
  init: RequestInit | undefined,
  members: readonly OrganizationMember[],
): Response {
  const headers = new Headers(init?.headers);
  if (!headers.get("idempotency-key"))
    return invalid("Every write needs an Idempotency-Key header.");
  const { ids } = JSON.parse(String(init?.body ?? "{}")) as { ids?: unknown };
  if (
    !Array.isArray(ids) ||
    ids.length < 1 ||
    ids.length > 100 ||
    ids.some((id) => typeof id !== "string")
  )
    return invalid("Name 1 to 100 people by their ids.");
  const wanted = new Set(ids as string[]);
  return NativeResponse.json({
    members: members.filter((member) => wanted.has(member.id)),
  });
}

/** What an OpenBot from before readOrganizationMembers answers a POST there: another route's 405. */
export function membersReadBeforeResponse(): Response {
  return NativeResponse.json(
    {
      type: "https://open.bot/errors/method-not-allowed",
      title: "Method not allowed.",
      status: 405,
      detail: "This address answers PATCH, DELETE.",
      code: "METHOD_NOT_ALLOWED",
    },
    {
      status: 405,
      headers: {
        "content-type": "application/problem+json",
        allow: "PATCH, DELETE",
      },
    },
  );
}
