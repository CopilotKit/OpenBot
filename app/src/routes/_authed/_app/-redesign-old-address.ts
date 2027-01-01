import type { QueryClient } from "@tanstack/react-query";
import { DesignUnknownError } from "@/lib/deployment/design-unknown";
import { redesignQueryOptions } from "@/lib/deployment/queries";
import { rememberedDesign } from "@/lib/deployment/remembered-design";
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
 *
 * THE SERVER'S ANSWER, NEVER ONLY THE ONE THIS BROWSER KEPT (lib/deployment/remembered-design.ts):
 * where a page goes, and whether the Chief of Staff's page may start a look, is decided on what the
 * server says now. A kept answer not yet read again waits for the server's.
 */
export async function redesignOffered(
  client: QueryClient | undefined,
): Promise<boolean> {
  if (!client || currentOrganizationId() === undefined) return false;
  try {
    const options = redesignQueryOptions();
    const answer = await client.ensureQueryData(options);
    // Kept from an earlier visit is stamped at 0 (`initialDataUpdatedAt`): not the server's yet.
    if (client.getQueryState(options.queryKey)?.dataUpdatedAt !== 0)
      return answer;
    return await client.fetchQuery(options);
  } catch {
    return false;
  }
}

/**
 * WHICH DESIGN TO DRAW, FOR THE SIGNED-IN GATE: the server's answer when it is in, else the one this
 * browser kept for the person in this organization (lib/deployment/remembered-design.ts), drawn at
 * once while the server is asked again behind it, as a feature switch service starts from its cached
 * flags. With nothing kept it waits for the server, as it always did.
 *
 * A FAILED READ IS NOT NO (lib/deployment/design-unknown.ts): with nothing kept it throws
 * `DesignUnknownError`, and the gate's error page says OpenBot isn't answering and asks again by
 * itself, backing off. FOUND ON STAGING BUILD 311, 1 JAN 2027: the deployment read answered 503, the
 * failure was read as no, and the app was drawn whole in today's design and stayed so.
 *
 * The kept answer is put in the cache here as well as by the read's own `initialData`: the frame's
 * placeholder may have built the read before the gate knew who is signed in, with nothing in it.
 */
export async function redesignToDraw(
  client: QueryClient | undefined,
): Promise<boolean> {
  const organization = currentOrganizationId();
  if (!client || organization === undefined) return false;
  const options = redesignQueryOptions();
  const kept = rememberedDesign(organization);
  if (kept !== undefined && client.getQueryData(options.queryKey) === undefined)
    client.setQueryData(options.queryKey, kept, { updatedAt: 0 });
  try {
    return await client.ensureQueryData({
      ...options,
      revalidateIfStale: true,
    });
  } catch (error) {
    throw new DesignUnknownError(
      error,
      client.getQueryState(options.queryKey)?.errorUpdatedAt ?? Date.now(),
    );
  }
}
