import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { GrokSourceSteps } from "@/components/imports/sources/grok";
import { GrokBotSourceSteps } from "@/components/imports/sources/grok-bot";
import { PageSection } from "@/components/layout/page-parts";
import { PageShell } from "@/components/layout/page-shell";
import { queryClient } from "@/query-client";

/**
 * The two Grok sources' steps as the import screen shows them: in the prose column of a page,
 * each under its own section, as a page of its own for import-grok-steps-layout.test.tsx to bundle
 * and load in a real browser. Nothing is asked of a server.
 */
window.fetch = (async () =>
  new Response("{}", { status: 404 })) as unknown as typeof fetch;

function Page() {
  return (
    <main className="min-h-screen bg-background text-foreground">
      <PageShell
        description="Bring your conversations and Bots over from another assistant."
        title="Import"
      >
        <div data-part="grok">
          <PageSection title="Grok">
            <div className="mt-2">
              <GrokSourceSteps />
            </div>
          </PageSection>
        </div>
        <div data-part="grok-bot">
          <PageSection title="Grok Bot">
            <div className="mt-2">
              <GrokBotSourceSteps />
            </div>
          </PageSection>
        </div>
      </PageShell>
    </main>
  );
}

const router = createRouter({
  routeTree: createRootRoute({ component: Page }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
