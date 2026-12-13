import { expect, test } from "bun:test";
import type {
  ListOrganizationMembersParams,
  OrganizationMember,
  OrganizationMemberPage,
} from "../src/api/generated/model";
import { readOrganizationAdmins } from "../src/organization-admins";

/**
 * Who the phone's app-access card names when only an admin can take the step, in an organization of thousands.
 *
 * The card read every member of the organization to find its owners and admins, a hundred at a time: fifty
 * requests in an organization of 5,000, five hundred in one of 50,000, before the sentence had a name. Now it asks
 * the server for the owners and admins alone (listOrganizationMembers with role), one request.
 *
 * `list` stands in for listOrganizationMembers as the server answers it (api/openapi/organizations.yaml): pages of
 * `limit`, a cursor while more remain, and `role` narrowing the list; or as an OpenBot from before `role`, which
 * ignores it and answers everybody.
 */

const member = (
  name: string | null,
  email: string,
  role: string,
): OrganizationMember => ({
  id: `usr_${email.split("@")[0]}`,
  email,
  name,
  image: null,
  role,
  joinedAt: "2026-11-01T09:00:00.000Z",
  removable: role !== "owner",
  assignableRoles: [],
});

const filler = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) =>
    member(`Member ${from + index}`, `m${from + index}@kiln.test`, "member"),
  );

/** 5,000 people: an admin early, an unknown role, the owner in the middle, an admin with no name at the end. */
const KILN = [
  ...filler(1, 40),
  member("Ines Duarte", "ines@kiln.test", "admin"),
  member("Billie Shaw", "billie@kiln.test", "billing"),
  ...filler(41, 2_500),
  member("Priya Raman", "priya@kiln.test", "owner"),
  ...filler(2_541, 2_455),
  member(null, "kit@kiln.test", "admin"),
];

function server(members: readonly OrganizationMember[], older = false) {
  const asked: ListOrganizationMembersParams[] = [];
  const list = async (
    params: ListOrganizationMembersParams,
  ): Promise<OrganizationMemberPage> => {
    asked.push(params);
    const roles = older ? [] : (params.role ?? []);
    const listed =
      roles.length === 0
        ? members
        : members.filter((one) =>
            (roles as string[]).includes(
              ["owner", "admin", "member"].includes(one.role)
                ? one.role
                : "member",
            ),
          );
    const start = params.cursor ? Number(params.cursor) : 0;
    const end = start + (params.limit ?? 50);
    return {
      members: listed.slice(start, end),
      nextCursor: end < listed.length ? String(end) : null,
    };
  };
  return { list, asked };
}

const NAMED = [
  { name: "Priya Raman", email: "priya@kiln.test" },
  { name: "Ines Duarte", email: "ines@kiln.test" },
  { name: null, email: "kit@kiln.test" },
];

test("an organization of 5,000 is one request for its owners and admins, owners first", async () => {
  const { list, asked } = server(KILN);
  expect(await readOrganizationAdmins(list)).toEqual(NAMED);
  expect(asked).toEqual([{ limit: 100, role: ["owner", "admin"] }]);
});

test("an OpenBot from before the role filter answers everybody, and only the owners and admins are named", async () => {
  const { list, asked } = server(KILN, true);
  expect(await readOrganizationAdmins(list)).toEqual(NAMED);
  // Every page, as the card always read it from such a server.
  expect(asked).toHaveLength(50);
});
