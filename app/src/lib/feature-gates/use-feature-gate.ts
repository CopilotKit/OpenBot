import { useQuery } from "@tanstack/react-query";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { myCapabilitiesQueryOptions } from "@/lib/enterprise/queries";
import { readSettled } from "@/lib/settled-read";
import { mayOpenSetup } from "@/lib/setup/queries";
import {
  GATES,
  type GateId,
  type GateNotice,
  type GateReader,
  type GateState,
  gateNotice,
  gateState,
} from "@openbot/shared/feature-gates";

/**
 * A feature's state for the person signed in, and what to say about it: the one way every screen
 * reads a gate (shared/feature-gates.ts). `before` is where the screen read the feature before the server said
 * `notSetUp`, for an older server. Pending until the deployment answer has been read, so no screen
 * draws a state it would take back.
 */
export function useFeatureGate(
  id: GateId,
  options: { before?: boolean; subject?: string } = {},
):
  | { pending: true }
  | {
      pending: false;
      state: GateState;
      notice: GateNotice | null;
      reader: GateReader;
    } {
  const deployment = useQuery(deploymentCapabilitiesQueryOptions());
  const user = useQuery(currentUserQueryOptions());
  const switchId = GATES[id].switch;
  // Only a gate with a switch asks for the person's switches.
  const mine = useQuery({
    ...myCapabilitiesQueryOptions(),
    enabled: switchId !== null,
  });
  if (!readSettled(deployment) || (switchId !== null && !readSettled(mine))) {
    return { pending: true };
  }
  const state = gateState(id, {
    ...(deployment.data ? { deployment: deployment.data } : {}),
    ...(options.before !== undefined ? { before: options.before } : {}),
    // Not read (an older server, or none to read): nothing is said to be turned off that isn't.
    ...(switchId && mine.data?.capabilities
      ? { switchOn: mine.data.capabilities[switchId] !== false }
      : {}),
  });
  const reader: GateReader = {
    admin: isOrganizationAdmin(user.data?.role),
    setsUp: mayOpenSetup(user.data, deployment.data),
    edition: deployment.data?.edition === "personal" ? "personal" : "team",
  };
  return {
    pending: false,
    state,
    notice: gateNotice(id, state, reader, options.subject),
    reader,
  };
}
