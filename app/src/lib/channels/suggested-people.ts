import { queryOptions } from "@tanstack/react-query";
import { listOrganizationMembers } from "@/lib/api/generated/organizations/organizations";
import { organizationId } from "@/lib/api/request";
import type { SuggestedPerson } from "@/lib/channels/new-conversation-suggestions";
import type { ChannelSummary } from "@/lib/channels/queries";
import { everyMember } from "@/lib/groups";

/**
 * The people a new conversation's card offers: the others in the person's latest shared
 * conversations, newest first, then members of the organization until there are enough. Never the
 * person themselves, nobody deactivated, nobody who has not signed in (no email yet).
 *
 * Read from what the API already answers, so no new read: up to three conversations' member lists,
 * and one page of the organization's members only when those leave a row empty. A conversation's
 * member list says nothing of who has been deactivated since, so each person found there is looked up
 * in the organization's member search first, and offered only while still a member there.
 */

/** How many people the card offers. */
const PEOPLE_SUGGESTED = 2;
/** How many recent shared conversations are read for people. */
const CONVERSATIONS_READ = 3;
/** One page of the organization's members is plenty to fill two rows. */
const ORGANIZATION_PAGE = 10;
/** How many people from those conversations are looked up, so a long list costs a few reads. */
const CHECKED = 6;

const recencyOf = (channel: ChannelSummary) =>
  channel.lastMessageAt ?? channel.createdAt;

export function suggestedPeopleQueryOptions(input: {
  roster: readonly ChannelSummary[];
  meId: string | undefined;
  enabled: boolean;
}) {
  const recent = input.roster
    .filter((channel) => channel.shared === true)
    .sort((one, two) => (recencyOf(one) > recencyOf(two) ? -1 : 1))
    .slice(0, CONVERSATIONS_READ)
    .map((channel) => channel.id);
  return queryOptions({
    queryKey: ["new-conversation", "suggested-people", input.meId, ...recent],
    enabled: input.enabled,
    staleTime: 30_000,
    queryFn: async ({ signal }): Promise<SuggestedPerson[]> => {
      const found: SuggestedPerson[] = [];
      const seen = new Set<string>();
      const offer = (person: SuggestedPerson) => {
        const email = person.email.trim().toLowerCase();
        if (!email || person.userId === input.meId || seen.has(email)) return;
        seen.add(email);
        found.push(person);
      };
      const lists = await Promise.all(
        recent.map((id) => everyMember(id).catch(() => [])),
      );
      const others = new Map<string, SuggestedPerson>();
      for (const members of lists)
        for (const member of members) {
          const email = (member.email ?? "").trim().toLowerCase();
          if (
            member.kind !== "person" ||
            !email ||
            member.id === input.meId ||
            others.has(email)
          )
            continue;
          others.set(email, {
            userId: member.id,
            name: member.name ?? null,
            email: member.email ?? "",
          });
        }
      // Looked up all at once; a lookup that fails passes that person over.
      const current = await Promise.all(
        [...others.entries()].slice(0, CHECKED).map(([email, person]) =>
          listOrganizationMembers(
            organizationId(),
            { search: email, limit: 5 },
            { signal, fallback: "Couldn't load your organization's people." },
          )
            .then(({ members }) =>
              members.some(
                (member) =>
                  member.email.toLowerCase() === email && !member.deactivated,
              )
                ? person
                : null,
            )
            .catch(() => null),
        ),
      );
      for (const person of current) if (person) offer(person);
      if (found.length < PEOPLE_SUGGESTED) {
        const page = await listOrganizationMembers(
          organizationId(),
          { limit: ORGANIZATION_PAGE },
          { signal, fallback: "Couldn't load your organization's people." },
        ).catch(() => ({ members: [] }));
        for (const member of page.members)
          if (!member.deactivated)
            offer({
              userId: member.id,
              name: member.name,
              email: member.email,
            });
      }
      return found.slice(0, PEOPLE_SUGGESTED);
    },
  });
}
