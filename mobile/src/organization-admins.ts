import type {
  ListOrganizationMembersParams,
  OrganizationMemberPage,
} from "./api/generated/model";
import type { AdminName } from "./app-access";

/**
 * The organization's owners and admins, owners first, each in the order they joined: who a member told only an
 * admin can take a step is told to go to (the app-access card). Asked of the server by role (listOrganizationMembers
 * with role), so an organization of thousands is one request, never every member. An OpenBot from before the role
 * filter answers everybody, which the filter here narrows as it always did; a role the app doesn't know is never an
 * admin's.
 *
 * `list` is listOrganizationMembers for the person's organization.
 */
export async function readOrganizationAdmins(
  list: (
    params: ListOrganizationMembersParams,
  ) => Promise<OrganizationMemberPage>,
): Promise<AdminName[]> {
  const members: OrganizationMemberPage["members"] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await list({
      limit: 100,
      role: ["owner", "admin"],
      ...(cursor ? { cursor } : {}),
    });
    members.push(...page.members);
    if (cursor) seen.add(cursor);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && !seen.has(cursor));
  const withRole = (role: string) =>
    members
      .filter((one) => one.role === role)
      .map((one) => ({ name: one.name, email: one.email }));
  return [...withRole("owner"), ...withRole("admin")];
}
