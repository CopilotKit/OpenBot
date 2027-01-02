import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as AppRoute } from "@/routes/_authed/_app";
import { Route as MemoryRoute } from "@/routes/_authed/_app/memory";
import { real, routeTreeWith } from "./real-route-ids";

/**
 * The Memory screen, as a page of its own for memory-show-more-browser.test.tsx and
 * memory-imported-origin-browser.test.tsx to bundle and load in a browser. It is the real route's page, in a frame as tall as the window that scrolls its page
 * column as the app's shell does; what the server answers comes from the test's routes at the API's
 * addresses.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: routeTreeWith(rootRoute, [
    real(AppRoute, {
      take: [],
      // The app's panel: exactly the window's height, the page column scrolling inside it.
      component: () => (
        <div className="flex h-svh flex-col overflow-hidden bg-background text-foreground">
          <Outlet />
        </div>
      ),
    }),
    real(MemoryRoute),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
