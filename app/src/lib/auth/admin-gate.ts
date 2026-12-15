import type { QueryClient } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { deploymentCapabilitiesQueryOptions } from "../deployment/queries";
import { currentUserQueryOptions } from "./queries";
import { isOrganizationAdmin } from "./roles";

/**
 * Admin's gate: Admin is for an admin of the organization the person is working in, in every
 * edition, and anybody else is sent home. In the personal edition the one person is the admin:
 * single-user mode signs them in as one (`DEV_ACTOR` on the server).
 *
 * The edition is read first, though nothing here depends on it: a page that draws something else
 * in the personal edition (`components/edition/for-a-team.tsx`) then knows which on its first
 * frame. One that could not be read is the team edition, as everywhere else.
 */
export async function adminGate(queryClient: QueryClient): Promise<void> {
  await queryClient
    .ensureQueryData(deploymentCapabilitiesQueryOptions())
    .catch(() => undefined);
  const user = await queryClient.ensureQueryData(currentUserQueryOptions());
  if (!isOrganizationAdmin(user?.role)) {
    throw redirect({ to: "/" });
  }
}
