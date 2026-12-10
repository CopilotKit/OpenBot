import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  cancelManagementEnrollment,
  setManagementUpdates,
  startManagementEnrollment,
} from "@/lib/api/generated/copilotkit-management/copilotkit-management";
import type { ManagementEnrollment } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import {
  type Management,
  type ManagementState,
  managementKeys,
} from "./queries";

const FALLBACK = "Couldn't change managed updates";

/** Read again behind the screen: the write is done when the server answers. */
function refreshManagement(queryClient: QueryClient) {
  inBackground(queryClient.invalidateQueries({ queryKey: managementKeys.all }));
}

/** The states this app draws; any other reads as not connected, as the read itself has it. */
const DRAWN: readonly string[] = [
  "not-connected",
  "waiting-for-approval",
  "waiting-for-agent",
  "connected",
  "connecting",
  "opted-out",
  "waiting-for-handoff",
] satisfies readonly ManagementState[];

/**
 * Start connecting: the server asks CopilotKit's management service for a code and waits for its
 * approval on its own. Started again while it is already waiting, the server changes nothing.
 *
 * The answer is where it now stands, code included, so the screen shows the code when the server
 * has it rather than a second round trip later.
 */
export function startManagementMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (): Promise<ManagementEnrollment> =>
      startManagementEnrollment(
        organizationId(),
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSuccess: (answer) => {
      const management: Management = {
        applies: true,
        status: {
          ...answer,
          state: DRAWN.includes(answer.state)
            ? (answer.state as ManagementState)
            : "not-connected",
        },
      };
      queryClient.setQueryData<Management>(managementKeys.status(), management);
    },
    // Also after a refusal: the server keeps the not-entitled one, and the screen drops Connect.
    onSettled: () => refreshManagement(queryClient),
  });
}

/**
 * Stop a connection that is waiting, and forget its code and its one-time token. Once connected it
 * is Disconnect: the server forgets the connection when the agent has stopped reporting in (it was
 * uninstalled), and refuses with a sentence saying why while the agent still reports.
 *
 * The answer holds nothing, and what the server does next (opted out, or not connected) is its own
 * decision, so the screen waits for the read that says where it now stands.
 */
export function cancelManagementMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (): Promise<void> => {
      await cancelManagementEnrollment(
        organizationId(),
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      );
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: managementKeys.all }),
  });
}

/** The answer drawn as the read draws it: a state this app doesn't know reads as not connected. */
function drawn(answer: ManagementEnrollment): Management {
  return {
    applies: true,
    status: {
      ...answer,
      state: DRAWN.includes(answer.state)
        ? (answer.state as ManagementState)
        : "not-connected",
    },
  };
}

/**
 * Turn managed updates on or off where CopilotKit Intelligence owns them (platform mode). Off needs a
 * reason: it also stops security fixes. The answer is where they now stand.
 */
export function setManagementUpdatesMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (change: {
      upgrades: "on" | "off";
      reason?: string;
    }): Promise<ManagementEnrollment> =>
      setManagementUpdates(
        organizationId(),
        change,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSuccess: (answer) =>
      queryClient.setQueryData<Management>(
        managementKeys.status(),
        drawn(answer),
      ),
    onSettled: () => refreshManagement(queryClient),
  });
}
