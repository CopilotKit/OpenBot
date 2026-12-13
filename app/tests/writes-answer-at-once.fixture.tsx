import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as BotRoute } from "@/routes/_authed/_app/bots.$agentId.index";
import { Route as BotsRoute } from "@/routes/_authed/_app/bots.index";
import { Route as RoutinesRoute } from "@/routes/_authed/_app/routines";

/**
 * The app's own Bots page (with its New Bot sheet), a Bot's own page and the Routines page, at their
 * own addresses, for writes-answer-at-once-browser.test.tsx to bundle and load in a browser. Each is
 * the app's route as `routeTree.gen.ts` places it, with its loader, read through the app's one query
 * client. What the server answers comes from the test's routes, which can hold any answer back.
 *
 * The page starts in `default`, the organization those routes answer for, as every test does
 * (preload.ts, which a page loaded in a browser does not run).
 */
setCurrentOrganization("default");

const rootRoute = createRootRoute({
  component: () => (
    <TooltipProvider>
      <Outlet />
    </TooltipProvider>
  ),
});

/** One of the app's file routes, placed at the root under the path the generated tree gives it. */
const placed = (route: unknown, path: string) =>
  (route as { update: (options: unknown) => never }).update({
    id: path,
    path,
    getParentRoute: () => rootRoute,
  });

const router = createRouter({
  context: { queryClient },
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    placed(BotsRoute, "/bots/"),
    placed(BotRoute, "/bots/$agentId/"),
    placed(RoutinesRoute, "/routines"),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
