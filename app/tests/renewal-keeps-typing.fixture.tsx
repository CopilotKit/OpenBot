import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { RenewalNotices } from "@/components/auth/renewal-notices";
import { OrganizationSettingsPage } from "@/components/organizations/organization-settings-page";
import { Toaster } from "@/components/ui/toast";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";

/**
 * Organization settings for Acme Freight on a hosted OpenBot, with the root's renewal notices, for
 * renewal-keeps-typing-browser.test.tsx to bundle and load in a browser. Everything the page reads
 * and writes goes to the test's server over real HTTP, so a hosted sign-in renewal is a real round
 * trip: the page leaves for the hosted sign-in and comes back, opened again from nothing.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  hostedSignIn: true,
});
const MINE = {
  organizations: [
    {
      id: "default",
      slug: "acme",
      name: "Acme Freight",
      role: "owner",
      personal: false,
      active: true,
    },
  ],
  canCreate: true,
  nextCursor: null,
};
queryClient.setQueryData(organizationKeys.mine(), {
  ...MINE,
  currentId: "default",
});

const rootRoute = createRootRoute({
  component: () => (
    <>
      <Toaster />
      <RenewalNotices />
      <Outlet />
    </>
  ),
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/organization",
      component: () => (
        <div className="h-svh overflow-auto bg-background text-foreground">
          <OrganizationSettingsPage />
        </div>
      ),
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
