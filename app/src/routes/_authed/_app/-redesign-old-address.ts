import type { QueryClient } from "@tanstack/react-query";
import { redesignQueryOptions } from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";

/**
 * Whether the Chief of Staff's pages are old addresses for the person signed in: true only once the
 * server has said it offers the new design to their organization (getDeployment's `redesign`). There,
 * Inbox is the person's work list across their Bots, and the Chief of Staff's coverage is "Checks
 * across Bots" in its settings, so its page, All tasks and Made send people to Inbox, and a found
 * item's page to its own page in Inbox.
 *
 * Asked in `beforeLoad`, so it is answered before any of those pages' loaders run: their read of the
 * Chief of Staff can set one up, and its first visit can start a look, which is a paid run. Opening
 * Inbox never starts anything (the leaders: an inbox is read safely, as RFC 9110 9.2.1's safe
 * methods are, and only an explicit "Work on it" starts work).
 *
 * Closed when unsure, as Bot Admin's offer is (`botAdminOffered`): no organization yet, an older
 * server that says nothing, or a failed read are all no, and today's pages open as they always have.
 * A cached answer is used as it stands, so a second visit asks nothing.
 */
export async function redesignOffered(
  client: QueryClient | undefined,
): Promise<boolean> {
  if (!client || currentOrganizationId() === undefined) return false;
  try {
    return await client.ensureQueryData(redesignQueryOptions());
  } catch {
    return false;
  }
}
