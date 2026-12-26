import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  cancelManagementEnrollment,
  startManagementEnrollment,
} from "@/lib/api/generated/copilotkit-management/copilotkit-management";
import type { ManagementEnrollment } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { licenceKeys } from "@/lib/licence/queries";
import {
  type Management,
  type ManagementState,
  managementKeys,
} from "./queries";

const FALLBACK = "Couldn't change managed updates";

/** Read again behind the screen: the write is done when the server answers. */
function refreshManagement(queryClient: QueryClient) {
  inBackground(queryClient.invalidateQueries({ queryKey: managementKeys.all }));
  refreshLicence(queryClient);
}

/**
 * Whether a paid license renews by itself hangs on being connected, so the License page and the bar
 * read it again too. Kept as they were, they went on saying that nothing is needed after Disconnect.
 */
function refreshLicence(queryClient: QueryClient) {
  inBackground(queryClient.invalidateQueries({ queryKey: licenceKeys.all }));
}

/** The states this app draws; any other reads as not connected, as the read itself has it. */
const DRAWN: readonly string[] = [
  "not-connected",
  "waiting-for-approval",
  "waiting-for-agent",
  "connected",
  "connecting",
  "opted-out",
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
    onSuccess: () => {
      refreshLicence(queryClient);
      return queryClient.invalidateQueries({ queryKey: managementKeys.all });
    },
  });
}
