import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { OrganizationSettingsPage } from "@/components/organizations/organization-settings-page";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";
import { Route as PeopleRoute } from "@/routes/_authed/admin/people";
import { real, routeTreeWith } from "./real-route-ids";

/**
 * Admin's People and Organization settings for Acme Freight, as pages of their own for
 * people-at-once-browser.test.tsx to bundle and load in a browser: `?screen=organization` draws
 * Organization settings, anything else People. Every answer comes from the test (`page.route`),
 * which holds a write or a read for as long as it likes.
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
});
queryClient.setQueryData(organizationKeys.mine(), {
  organizations: [
    {
      id: "default",
      slug: "acme",
      name: "Acme Freight",
      role: "admin",
      personal: false,
      active: true,
    },
  ],
  canCreate: true,
  currentId: "default",
});

const organization =
  new URLSearchParams(location.search).get("screen") === "organization";
// People is the real page at its real address, under its real id (real-route-ids.ts).
const rootRoute = createRootRoute({
  component: () => (
    <div className="h-svh overflow-auto bg-background text-foreground">
      {organization ? <OrganizationSettingsPage /> : <Outlet />}
    </div>
  ),
});
const router = createRouter({
  routeTree: routeTreeWith(rootRoute, [real(PeopleRoute)]),
  history: createMemoryHistory({ initialEntries: ["/admin/people"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
