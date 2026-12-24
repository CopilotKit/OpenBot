import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ArtifactCard } from "@/components/artifacts/artifact-card";
import { ArtifactsPage } from "@/components/artifacts/artifacts-page";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  type AuthenticatedUser,
  currentUserQueryOptions,
} from "@/lib/auth/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * Two cards a Bot's turn drew, and the Artifacts page, as the app draws them, for
 * artifact-sign-in-refusal-browser.test.tsx to load in a real browser. The test's server answers one
 * card's artifact not found, and the other card's and the page's list with the refusal an app's
 * sign-in from before artifacts had permissions of their own gets.
 */
function Screen() {
  return (
    <div style={{ maxWidth: 720, padding: 16 }}>
      <div data-testid="refused">
        <ArtifactCard
          artifact={{
            id: "refused-1",
            title: "Sales dashboard (mock data)",
            kind: "dashboard",
            version: 1,
          }}
        />
      </div>
      <div data-testid="gone">
        <ArtifactCard
          artifact={{
            id: "gone-1",
            title: "Launch plan",
            kind: "document",
            version: 1,
          }}
        />
      </div>
      <div data-testid="page">
        <ArtifactsPage
          filter={{ view: "all", kind: undefined, search: "", layout: "grid" }}
          onFilterChange={() => {}}
          onOpen={() => {}}
          openId={undefined}
        />
      </div>
    </div>
  );
}

const router = createRouter({
  routeTree: createRootRoute({ component: Screen }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

setCurrentOrganization("org-acme");
queryClient.setQueryData(currentUserQueryOptions().queryKey, {
  id: "person-eli",
  email: "eli@acme.test",
  name: "Eli",
  role: "member",
  onboarding: null,
} as unknown as AuthenticatedUser);

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
