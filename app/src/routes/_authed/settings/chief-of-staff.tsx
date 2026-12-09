import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ChiefOfStaffOverview } from "@/components/chief-of-staff/overview";
import { ChiefOfStaffSetup } from "@/components/chief-of-staff/setup";
import { PageShell } from "@/components/layout/page-shell";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { loadFailure } from "@/lib/load-failure";

export const Route = createFileRoute("/_authed/settings/chief-of-staff")({
  component: ChiefOfStaffPage,
});

/**
 * The person's Chief of Staff: setting it up before there is one, its page after. One address for
 * both, so the row in Notifications and a link from anywhere land on the right one.
 */
function ChiefOfStaffPage() {
  const state = useQuery(chiefOfStaffQueryOptions());
  if (state.isPending) return null;
  if (state.error)
    return (
      <PageShell title="Chief of Staff">
        <p className="mt-8 text-destructive text-sm" role="alert">
          {loadFailure(
            state.error,
            "Couldn't load your Chief of Staff. Try again in a moment.",
          )}
        </p>
      </PageShell>
    );
  const { chiefOfStaff, off } = state.data;
  return chiefOfStaff ? (
    <ChiefOfStaffOverview chiefOfStaff={chiefOfStaff} off={off} />
  ) : (
    <ChiefOfStaffSetup off={off} />
  );
}
