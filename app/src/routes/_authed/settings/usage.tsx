import { useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  Navigate,
  redirect,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { RunUsagePage } from "@/components/org-pages/run-usage-page";
import { UsagePage } from "@/components/usage/usage-report";
import {
  deploymentCapabilitiesQueryOptions,
  useRedesignAnswer,
} from "@/lib/deployment/queries";
import { type UsageSearch, usageSearch } from "@/lib/token-usage/view";
import { redesignOffered } from "@/routes/_authed/_app/-redesign-old-address";

/**
 * Settings, Usage. In the new design: the runs the signed-in person's Bots made, which every OpenBot
 * counts, so it opens everywhere; the tokens open from a row where the server keeps them
 * (usage_.tokens.tsx). In today's design: how many tokens their Bots used, by Bot or by model, only
 * where the server keeps token counts (`tokenUsage`); anywhere else the address goes to Settings.
 * Anybody may read their own, as Claude's and Cursor's members can.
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
    if (capabilities?.tokenUsage === true) return;
    if (await redesignOffered(context.queryClient)) return;
    throw redirect({ to: "/settings" });
  },
  component: MyUsagePage,
});

/** Search is read without `strict`, as on Admin's Usage, so a test can mount the page elsewhere. */
function MyUsagePage() {
  const redesign = useRedesignAnswer();
  const search = usageSearch(useSearch({ strict: false }));
  const navigate = useNavigate();
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  // Decided on the server's answer, never before it is in (`useRedesignAnswer`).
  if (redesign === undefined) return null;
  // The new design's Usage counts runs, and opens the tokens from a row (usage_.tokens.tsx).
  if (redesign) return <RunUsagePage />;
  // Today's is the tokens alone: without them, Settings, as before.
  if (capabilities && capabilities.tokenUsage !== true)
    return <Navigate replace to="/settings" />;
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
