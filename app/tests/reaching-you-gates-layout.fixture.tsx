import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ReachingYou } from "@/components/delivery/reaching-you";
import { PageShell } from "@/components/layout/page-shell";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A Bot's Reaching you as the app draws it, as a page of its own for reaching-you-gates-layout.test.tsx to bundle and
 * load in a browser: the real `ReachingYou` in the page it sits in, and stand-ins for Setup and Permissions for its
 * links to land on. What the server answers (what this OpenBot has set up, the person, their switches) comes from the
 * test's routes.
 */
setCurrentOrganization("default");

const root = createRootRoute({
  component: () => (
    <div className="flex h-svh min-h-0 flex-col overflow-y-auto bg-background text-foreground">
      <Outlet />
    </div>
  ),
});
const router = createRouter({
  routeTree: root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: "/bots/expenses/reach",
      component: () => (
        <PageShell
          description="Where this Bot's conversations continue outside OpenBot."
          title="Reaching you"
        >
          <ReachingYou agentId="expenses" />
        </PageShell>
      ),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/settings/setup",
      component: () => <h1>Setup</h1>,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/admin/permissions",
      component: () => <h1>Permissions</h1>,
    }),
  ]),
});

const element = document.getElementById("root");
if (element)
  createRoot(element).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
