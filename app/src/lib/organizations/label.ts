import type { Organization } from "@/lib/api/generated/model";

/**
 * The names a person's own organization is given before anybody names it: OpenBot's ("Ada’s
 * organization", "Ada Lovelace's organization", "My organization", server organizations/own.ts),
 * and the sign-up's and Clerk's person-named defaults, which read the same.
 */
const GIVEN_OWN_NAME = /^(?:my organization|.+['’]s organization)$/i;

/**
 * What a person's own organization is stored as when they clear the name they gave it: a given name
 * (the server's own `UNNAMED_OWN_ORGANIZATION`), which every screen reads as "Personal" again.
 */
export const UNNAMED_OWN_ORGANIZATION = "My organization";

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
 * A box that renames the organization starts from {@link chosenName}, never the label.
 */
export function organizationLabel(
  organization: Pick<Organization, "personal" | "name">,
): string {
  if (!organization.personal) return organization.name;
  const name = organization.name.trim();
  return !name || GIVEN_OWN_NAME.test(name) ? "Personal" : `Personal · ${name}`;
}

/**
 * What a sentence calls the organization, where the label would read as a place name: "Everyone in
 * Personal can use it", "you're the only member of Personal · Acme". An organization of others is
 * its name. The person's own one is the name they chose for it, and while it has only the name it
 * was given, "your Personal organization", as ChatGPT says "your Personal workspace" beside its
 * "Personal" label. A sentence that says who something reaches reads this
 * (`useCurrentOrganizationInWords`), never {@link organizationLabel}.
 */
export function organizationInWords(
  organization: Pick<Organization, "personal" | "name">,
): string {
  if (!organization.personal) return organization.name.trim();
  return chosenName(organization) || OWN_ORGANIZATION_IN_WORDS;
}

/** The person's own organization, in a sentence, while nobody has named it. */
export const OWN_ORGANIZATION_IN_WORDS = "your Personal organization";

/**
 * FOUND ON STAGING (first run, 1 Jan 2027): About you's Organization box showed a new person's own
 * organization as it is stored, "Finn Tester's organization", and from the next step on every
 * screen called it "Personal" ({@link organizationLabel}), so the name on the setup screen looked
 * lost. A box that names the organization holds what the person chose for it: an organization's
 * whole name, and for their own one only a name somebody gave it, which is empty while it still has
 * the name it was given. What they type there is what every screen then shows, through the one rule
 * ({@link organizationLabel}): "Personal" when it stays empty, "Personal · Acme" for "Acme".
 */
export function chosenName(
  organization: Pick<Organization, "personal" | "name">,
): string {
  const name = organization.name.trim();
  return organization.personal && GIVEN_OWN_NAME.test(name) ? "" : name;
}

/**
 * The name to store for what was typed in such a box: as typed, and for the person's own
 * organization left empty, a given name, which reads "Personal" again. Undefined when it is what is
 * stored already, so nothing is saved.
 */
export function nameToStore(
  organization: Pick<Organization, "personal" | "name">,
  typed: string,
): string | undefined {
  const wanted = typed.trim();
  if (wanted === chosenName(organization)) return undefined;
  if (wanted === "")
    return organization.personal ? UNNAMED_OWN_ORGANIZATION : undefined;
  return wanted;
}
