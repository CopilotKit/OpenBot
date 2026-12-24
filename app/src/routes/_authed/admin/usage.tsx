import {
  createFileRoute,
  redirect,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { UsagePage } from "@/components/usage/usage-report";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { type UsageSearch, usageSearch } from "@/lib/token-usage/view";

/**
 * Admin's Usage: how many tokens everybody's model calls used in this organization. The view (range,
 * interval, grouping) is in the address, so it reloads and can be linked to. Only where the server
 * keeps token counts (`tokenUsage`); anywhere else Admin has no such page, and its address goes to
 * Admin's overview.
 */
export const Route = createFileRoute("/_authed/admin/usage")({
  validateSearch: (raw: Record<string, unknown>): UsageSearch =>
    usageSearch(raw),
  beforeLoad: async ({ context }) => {
    // A router built without the app's context, as some tests build, decides nothing here.
    if (!context.queryClient) return;
    const capabilities = await context.queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined);
    if (capabilities?.tokenUsage !== true) throw redirect({ to: "/admin" });
  },
  component: AdminUsagePage,
});

/**
 * Search is read without `strict`, so the page also renders where it is mounted on a route of
 * another name, as its browser test does; the route's own `validateSearch` has already checked it.
 */
function AdminUsagePage() {
  const search = usageSearch(useSearch({ strict: false }));
  const navigate = useNavigate();
  return (
    <UsagePage
      onSearch={(next) =>
        void navigate({ search: next as never, replace: true })
      }
      scope="organization"
      search={search}
    />
  );
}
