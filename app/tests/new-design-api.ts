import { getGetChiefOfStaffUrl } from "@/lib/api/generated/chief-of-staff/chief-of-staff";
import { getGetDeploymentUrl } from "@/lib/api/generated/organization-settings/organization-settings";
import type { ChiefOfStaffAnswer } from "@/lib/chief-of-staff/queries";

/**
 * THE READS EVERY SCREEN MAKES ONCE THE SERVER OFFERS THE NEW DESIGN, answered as the server answers
 * them, for a test whose `fetch` fake says the new design is on.
 *
 * - The deployment's `redesign` switch, which turns the new design on.
 * - The coordinator's state (the person's Chief of Staff, none set up here): every list and picker of
 *   Bots waits for it in the new design (`useListedBots`), so the coordinator is never offered.
 *
 * A fake that answers the switch but not the coordinator's state leaves that read failing, and
 * retried: Home's box, its model picker and its Send stay disabled until the retries give up, and a
 * test that picks a model before sending fails on a disabled control that has nothing to do with
 * what it tests (home-model-picker, 31 Dec 2026). Answering both here, once, keeps every such fake in
 * step with the server as the new design adds reads.
 *
 * Returns undefined for anything else, for the caller's own fake to answer.
 */
export function answerNewDesignReads(
  url: URL,
  on: boolean,
  organization = "default",
): Response | undefined {
  if (url.pathname === getGetDeploymentUrl(organization))
    return on ? Response.json({ redesign: true }) : undefined;
  if (url.pathname === getGetChiefOfStaffUrl(organization, "me")) {
    const none: ChiefOfStaffAnswer = { chiefOfStaff: null, off: null };
    return Response.json(none);
  }
  return undefined;
}
