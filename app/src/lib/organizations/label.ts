import type { Organization } from "@/lib/api/generated/model";

/**
 * The names a person's own organization is given before anybody names it: OpenBot's ("Ada’s
 * organization", "Ada Lovelace's organization", "My organization", server organizations/own.ts),
 * and the sign-up's and Clerk's person-named defaults, which read the same.
 */
const GIVEN_OWN_NAME = /^(?:my organization|.+['’]s organization)$/i;

/**
 * What OpenBot calls an organization wherever it shows one, the one name every screen reads: the
 * account menu, Settings' organization group, Switch organization and every page that says whose
 * something is (`useCurrentOrganizationName`). The person's own one is "Personal", as the design
 * names it: it is their own space, and a given name ("Ada's organization") read like a second
 * company next to the one they work for. One that carries another name keeps it beside the word,
 * "Personal · CopilotKit", so it reads the same here as on the CopilotKit dashboard and in its
 * sign-in. The sign-up can name somebody's own organization after their address's domain, which is
 * their company's name, and hiding it made one organization look like two.
 *
 * Only a box that renames the organization shows its stored name (`useCurrentOrganizationStoredName`).
 */
export function organizationLabel(
  organization: Pick<Organization, "personal" | "name">,
): string {
  if (!organization.personal) return organization.name;
  const name = organization.name.trim();
  return !name || GIVEN_OWN_NAME.test(name) ? "Personal" : `Personal · ${name}`;
}
