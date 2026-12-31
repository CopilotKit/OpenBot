import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { BrowserPage } from "@/components/browser/browser-page";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * Teach a Bot as the app draws it in its pane, as a page of its own for teach-a-bot-back-layout.test.tsx to bundle and
 * load in a browser: the real `BrowserPage` at `/browser`, and a stand-in Plugins page at `/skills` for its Back to land on.
 * What the server answers (the person's browser, their recordings) comes from the test's routes.
 *
 * The page has no sign-in in front of it, so it starts in `default`, the organization those routes answer for.
 */
setCurrentOrganization("default");

const root = createRootRoute({
  component: () => (
    // The app's pane: a column the height of the window, which the page fills.
    <div className="flex h-svh min-h-0 flex-col bg-background text-foreground">
      <Outlet />
    </div>
  ),
});
const router = createRouter({
  routeTree: root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: "/browser",
      component: BrowserPage,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/skills",
      component: () => <h1>Plugins</h1>,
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
