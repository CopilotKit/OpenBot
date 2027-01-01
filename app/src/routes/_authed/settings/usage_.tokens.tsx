import {
  createFileRoute,
  Navigate,
  redirect,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { UsagePage } from "@/components/usage/usage-report";
import {
  deploymentCapabilitiesQueryOptions,
  useRedesignAnswer,
} from "@/lib/deployment/queries";
import { type UsageSearch, usageSearch } from "@/lib/token-usage/view";

/**
 * Usage's tokens, in the new design: how many tokens the signed-in person's Bots used for them, by
 * Bot or by model, with Export CSV. The new design's Usage counts runs first and opens this from a
 * row; today's design draws tokens on Usage itself, so there this address goes to Usage. Only where
 * the server keeps token counts (`tokenUsage`).
 */
export const Route = createFileRoute("/_authed/settings/usage_/tokens")({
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
  component: MyTokensPage,
});

/** Search is read without `strict`, as on Usage, so a test can mount the page elsewhere. */
function MyTokensPage() {
  const redesign = useRedesignAnswer();
  const search = usageSearch(useSearch({ strict: false }));
  const navigate = useNavigate();
  // Decided on the server's answer, never before it is in (`useRedesignAnswer`).
  if (redesign === undefined) return null;
  if (!redesign)
    return <Navigate replace search={search} to="/settings/usage" />;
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
