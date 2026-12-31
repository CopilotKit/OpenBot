/**
 * Whether the server offers the new design to the person signed in: `redesign` on what this OpenBot
 * offers them (getDeployment), as the web app reads it. Absent (an older server, or a person not
 * offered it) or false, the phone keeps today's design; so does a phone not signed in, and one still
 * waiting for the answer, so today's design never flickers away for somebody not offered the new one.
 */
import type { Deployment } from "./api/generated/model";
import { authClient } from "./auth";
import { queries } from "./queries";
import { useLoad } from "./use-load";

/** Whether this answer offers the person the new design. */
export function redesignOffered(deployment: Deployment | undefined): boolean {
  // Read by name: an answer from a server that offers it carries `redesign`, an older one doesn't.
  return (deployment as { redesign?: unknown } | undefined)?.redesign === true;
}

/** Whether to draw the new design, from the deployment the phone holds. */
export function useRedesign(): boolean {
  const { data: session } = authClient.useSession();
  return redesignOffered(useLoad(queries.deployment(), Boolean(session)).data);
}
