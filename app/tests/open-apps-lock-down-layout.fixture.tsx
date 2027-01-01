import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { OpenAppsSection } from "@/components/admin/controls/open-apps-section";
import { PageShell } from "@/components/layout/page-shell";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * Admin, Connectors: Giving Bots access to connectors, as the app draws it, as a page of its own for
 * open-apps-lock-down-layout.test.tsx to bundle and load in a browser. `?preview=1` is a deployment
 * that says `appsLockDownPreview`; without it, one that doesn't, which draws the dialog as it was
 * before the count. What the server answers comes from the test's routes.
 *
 * The page has no sign-in in front of it, so it starts in `default`, the organization those routes
 * answer for.
 */
setCurrentOrganization("default");

const offers = new URLSearchParams(location.search).get("preview") === "1";
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  ...(offers ? { appsLockDownPreview: true } : {}),
});

const router = createRouter({
  routeTree: createRootRoute({
    component: () => (
      <div className="min-h-svh bg-background text-foreground">
        <PageShell
          description="Choose which connectors Bots can use."
          title="Connectors"
        >
          <OpenAppsSection />
        </PageShell>
      </div>
    ),
  }),
});

const element = document.getElementById("root");
if (element)
  createRoot(element).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
