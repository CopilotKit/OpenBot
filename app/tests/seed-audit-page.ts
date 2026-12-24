import type { QueryClient } from "@tanstack/react-query";
import type { AuditEvent } from "@/components/audit/audit-cells";
import { peopleNamedBy } from "@/components/manage/audit-page";
import { auditKeys } from "@/lib/audit/queries";
import { organizationKeys } from "@/lib/organizations/queries";

/**
 * One page of the trail in the cache, as `GET /api/admin/audit-events` answers it (`{ events }`, and
 * `nextCursor` when older events remain), under the key the page asks for the view `search` with.
 * The page reads it as the first page of its paged query.
 */
export function seedAuditPage(
  queryClient: QueryClient,
  search: string,
  page: { events: unknown[]; nextCursor?: string },
): void {
  queryClient.setQueryData(auditKeys.list(search), {
    pages: [page],
    pageParams: [""],
  });
}

/**
 * The members among the people a page of rows names, in the cache under the key the page asks for
 * them by (readOrganizationMembers, organizationMembersNamedQueryOptions), as `default` answers it:
 * those of `members` the rows name.
 */
export function seedPeopleNamed(
  queryClient: QueryClient,
  events: unknown[],
  members: { id: string; email: string; name: string | null }[],
): void {
  const ids = [...new Set(peopleNamedBy(events as AuditEvent[]))].sort();
  queryClient.setQueryData(
    organizationKeys.named("default", ids),
    members.filter((member) => ids.includes(member.id)),
  );
}
