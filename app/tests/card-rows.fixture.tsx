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
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { ThemeProvider } from "@/components/theme-provider";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { SectionProvider } from "@/lib/sections";
import { queryClient } from "@/query-client";
import { Route as BotRoute } from "@/routes/_authed/_app/bots.$agentId.index";
import { Route as GeneralRoute } from "@/routes/_authed/settings/index";

/**
 * Settings → General and a Bot's page, as pages of their own for card-rows-browser.test.tsx to
 * bundle and load in a browser: the app's own routes, at their own addresses, General in Settings'
 * frame, their rows the cards `PageRows` draws. What the server answers comes from the test.
 */
setCurrentOrganization("default");

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_authed",
});

const settingsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "settings",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <SettingsSidebar />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});

const appRoute = createRoute({
  getParentRoute: () => authedRoute,
  id: "_app",
  component: () => (
    <SectionProvider>
      <div className="flex h-svh flex-col overflow-hidden bg-background">
        <Outlet />
      </div>
    </SectionProvider>
  ),
});

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([
      appRoute.addChildren([
        (
          BotRoute as unknown as {
            update: (options: unknown) => never;
          }
        ).update({
          id: "/bots/$agentId/",
          path: "/bots/$agentId",
          getParentRoute: () => appRoute,
        }),
      ]),
      settingsRoute.addChildren([
        (
          GeneralRoute as unknown as {
            update: (options: unknown) => never;
          }
        ).update({
          id: "/",
          path: "/",
          getParentRoute: () => settingsRoute,
        }),
      ]),
    ]),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>,
  );
