import { createFileRoute, redirect } from "@tanstack/react-router";
import { PageShell } from "@/components/layout/page-shell";
import { MemoryList, RememberFact } from "@/components/memory/memories";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { deploymentOffersMemory } from "@/lib/deployment/queries";
import {
  memoryPagesQueryOptions,
  memorySourcesQueryOptions,
} from "@/lib/memory";
import { loadFirstScreen } from "@/lib/route-data";

/**
 * Memory: what your Bots remember about you, and facts you add for all of them. The every-Bot page
 * of Memory, in the main menu beside Bots; which apps one Bot learns from is on that Bot's Memory
 * page.
 */
export const Route = createFileRoute("/_authed/_app/memory")({
  // The personal edition has no memory (see `offersMemory`), so its Bots page is where this goes.
  // `/settings/memory` and `/capabilities/memory` forward here and land there too.
  beforeLoad: async ({ context }) => {
    if (!(await deploymentOffersMemory(context.queryClient))) {
      throw redirect({ to: "/bots", replace: true });
    }
  },
  loader: ({ context }) =>
    // The list's first page, not all of it: the rest is read as the person scrolls.
    loadFirstScreen(context.queryClient, [
      memoryPagesQueryOptions(),
      agentListQueryOptions(),
      memorySourcesQueryOptions(),
    ]),
  component: MemoryPage,
});

function MemoryPage() {
  return (
    <PageShell
      action={<RememberFact />}
      className="@container"
      description="Your Bots remember facts about you and use them in every conversation."
      learnMore="Facts you add, or ask a Bot to remember, reach all your Bots. A fact a Bot notices by itself stays with that Bot, and you can confirm or forget it here."
      title="Memory"
    >
      <MemoryList />
    </PageShell>
  );
}
