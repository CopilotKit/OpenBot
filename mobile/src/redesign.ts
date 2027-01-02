/**
 * Whether the signed-in person gets the new design on the phone, and which parts of it this server serves.
 *
 * One switch: `redesign` on what this OpenBot offers the person (getDeployment), offered to a deployment's test
 * organizations first, the way Bot Admin is, and read here as the web app reads it. Absent (a server from before it)
 * or false, the phone keeps today's app unchanged; so does a phone not signed in, and one still waiting for the
 * answer, so today's design never flickers away for somebody not offered the new one. True, the phone draws the new
 * design, and each part that needs the server shows only where the server says it serves it:
 *
 * - `mainConversations`: a main chat per Bot, its subthreads, who drives each, work tags and unread from the server.
 * - `personalOrder`: the person's own Bot order and groups, pin order, archive and restore.
 * - `requests`: what the person's Bots wait on them for, one record each, for the dock and Inbox.
 * - `inbox`: Inbox's dismiss, its history of finished and dismissed work, the day and Later on the task list.
 * - `listFilters`: search's Show only choices the server narrows by, Shared among them.
 *
 * A capability without the switch shows nothing new; the switch without a capability shows the new look over today's
 * behaviour for that part. Nothing is ever reconstructed from the existence of an address.
 *
 * Screens read it through `useRedesign` (./use-redesign.ts); this file stays free of the app's packages so its rule is
 * tested on its own.
 */
import type { Deployment } from "./api/generated/model";

/** What of the new design this answer offers the person. */
export type RedesignOffer = {
  /** The new design at all. Everything below is false while this is. */
  on: boolean;
  mainConversations: boolean;
  personalOrder: boolean;
  requests: boolean;
  inbox: boolean;
  listFilters: boolean;
};

/** Nothing of the new design: an older server, nobody signed in, or a person outside the test group. */
export const REDESIGN_OFF: RedesignOffer = {
  on: false,
  mainConversations: false,
  personalOrder: false,
  requests: false,
  inbox: false,
  listFilters: false,
};

/** Whether this answer offers the person the new design. Only an exact `true` does. */
export function redesignOffered(
  deployment: Deployment | undefined | null,
): boolean {
  return deployment?.redesign === true;
}

/** What of the new design a deployment answer offers. Only an exact `true` turns anything on. */
export function redesignOffer(
  deployment: Deployment | undefined | null,
): RedesignOffer {
  if (!deployment || !redesignOffered(deployment)) return REDESIGN_OFF;
  return {
    on: true,
    mainConversations: deployment.mainConversations === true,
    personalOrder: deployment.personalOrder === true,
    requests: deployment.requests === true,
    inbox: deployment.inbox === true,
    listFilters: deployment.listFilters === true,
  };
}
