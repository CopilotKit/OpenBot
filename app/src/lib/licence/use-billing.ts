import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { usePlan } from "@/lib/plan/queries";
import { readSettled } from "@/lib/settled-read";
import {
  type Billing,
  type BillingStatus,
  billingQueryOptions,
  billingStatus,
} from "./billing";

/**
 * The billing state of the plan the organization is on, asked for only where there is one: where the
 * company has a license of its own (`licenceStatus`), and where the plan is the organization's own
 * (`getOrganizationPlan`'s `required`). The OpenBot that OpenBot Desktop runs and an older server send
 * no request. `isPending` only while the first answer is on its way (lib/settled-read.ts).
 *
 * `cloud` is a plan of the organization's own. It has no connection to make, so `connected` is true
 * there whatever the server says of it, and no screen asks anybody to connect it.
 */
export function useBilling(): {
  billing: Billing | null;
  status: BillingStatus;
  cloud: boolean;
  isPending: boolean;
} {
  const known = useCurrentOrganizationId() !== undefined;
  const licensed =
    useQuery({ ...deploymentCapabilitiesQueryOptions(), enabled: known }).data
      ?.licenceStatus === true;
  const cloud = usePlan()?.required === true && !licensed;
  const asks = known && (licensed || cloud);
  const read = useQuery({ ...billingQueryOptions(), enabled: asks });
  const answer = asks ? (read.data ?? null) : null;
  const billing = useMemo(
    () => (answer && cloud ? { ...answer, connected: true } : answer),
    [answer, cloud],
  );
  return {
    billing,
    status: billingStatus(billing),
    cloud,
    isPending: asks && !readSettled(read),
  };
}
