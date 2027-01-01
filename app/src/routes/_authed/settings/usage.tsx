import {
  createFileRoute,
  redirect,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { RunUsagePage } from "@/components/org-pages/run-usage-page";
import { UsagePage } from "@/components/usage/usage-report";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { type UsageSearch, usageSearch } from "@/lib/token-usage/view";

/**
 * Settings, Usage: how many tokens the signed-in person's Bots used for them, by Bot or by model.
 * Anybody may read their own, as Claude's and Cursor's members can. Only where the server keeps
 * token counts (`tokenUsage`); anywhere else the address goes to Settings.
 */
export const Route = createFileRoute("/_authed/settings/usage")({
  validateSearch: (raw: Record<string, unknown>): UsageSearch =>
    usageSearch(raw),
  beforeLoad: async ({ context }) => {
    // A router built without the app's context, as some tests build, decides nothing here.
    if (!context.queryClient) return;
    const capabilities = await context.queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined);
    if (capabilities?.tokenUsage !== true) throw redirect({ to: "/settings" });
  },
  component: MyUsagePage,
});

/** Search is read without `strict`, as on Admin's Usage, so a test can mount the page elsewhere. */
function MyUsagePage() {
  const drawn = useRedesignDrawn();
  const search = usageSearch(useSearch({ strict: false }));
  const navigate = useNavigate();
  // The new design's Usage counts runs, and opens the tokens from a row (usage_.tokens.tsx).
  if (drawn) return <RunUsagePage />;
  return (
    <UsagePage
      onSearch={(next) =>
        void navigate({ search: next as never, replace: true })
      }
      scope="mine"
      search={search}
    />
  );
}
