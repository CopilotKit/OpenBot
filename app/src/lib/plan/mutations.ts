import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  cancelOrganizationPlan,
  keepOrganizationPlan,
} from "@/lib/api/generated/organizations/organizations";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { type PlanStatus, planKeys } from "./queries";

const CANCEL_FALLBACK = "Couldn't cancel the plan. Try again in a moment.";
const KEEP_FALLBACK = "Couldn't keep the plan. Try again in a moment.";

/** The plan as the server just answered it, on every screen that shows it. */
function putPlan(queryClient: QueryClient, plan: PlanStatus) {
  queryClient.setQueryData<PlanStatus>(planKeys.current(), plan);
  inBackground(refreshPlan(queryClient));
}

/**
 * Read the plan again. After a refusal the write waits for this before its error is shown: the plan
 * may have ended since the page was opened, and then the screen changes to say so and there is no
 * error left to show.
 */
const refreshPlan = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ queryKey: planKeys.all });

/** Stops the plan renewing: it runs to the end of the month paid for. */
export function cancelPlanMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (): Promise<PlanStatus> =>
      cancelOrganizationPlan(
        organizationId(),
        { "Idempotency-Key": idempotencyKey() },
        { fallback: CANCEL_FALLBACK },
      ),
    onSuccess: (plan) => putPlan(queryClient, plan),
    onError: () => refreshPlan(queryClient),
  });
}

/** Takes a cancel back, while the plan still runs. */
export function keepPlanMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (): Promise<PlanStatus> =>
      keepOrganizationPlan(
        organizationId(),
        { "Idempotency-Key": idempotencyKey() },
        { fallback: KEEP_FALLBACK },
      ),
    onSuccess: (plan) => putPlan(queryClient, plan),
    onError: () => refreshPlan(queryClient),
  });
}
