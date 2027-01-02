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
import {
  ChangeProviderPage,
  ConnectProviderPage,
  ProviderPage,
} from "@/components/settings/provider-pages";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { ThemeProvider } from "@/components/theme-provider";
import { SidebarInset } from "@/components/ui/sidebar";
import { providerSearch, scopeOf } from "@/lib/ai-connection/paths";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as SettingsProvidersRoute } from "@/routes/_authed/settings/providers";
import { Route as SettingsRoute } from "@/routes/_authed/settings/route";
import { real, routeTreeWith } from "./real-route-ids";

/**
 * Settings → AI providers and its own screens (provider-pages.tsx: Connect another AI, a provider's
 * page and its Change), in the app's real settings frame, for ai-connection-at-once-browser.test.tsx
 * to bundle and load in a browser. What the server answers comes from the test's routes.
 *
 * Started in `default`, the organization those routes answer for, as every test does.
 */
setCurrentOrganization("default");

function SettingsFrame() {
  return (
    <SidebarShell className="h-svh overflow-hidden">
      <SettingsSidebar />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "settings-frame",
  component: SettingsFrame,
});

const connectRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/settings/providers/new",
  validateSearch: providerSearch,
  component: function Connect() {
    return <ConnectProviderPage scope={scopeOf(connectRoute.useSearch())} />;
  },
});
const providerRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/settings/providers/$provider",
  validateSearch: providerSearch,
  component: function Provider() {
    const { provider } = providerRoute.useParams();
    // This router isn't the app's registered one: read the search as the app's does.
    const search = providerSearch(
      providerRoute.useSearch() as Record<string, unknown>,
    );
    return (
      <ProviderPage
        connected={search.connected}
        id={provider}
        scope={scopeOf(search)}
      />
    );
  },
});
const changeRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/settings/providers/$provider/change",
  validateSearch: providerSearch,
  component: function Change() {
    const { provider } = changeRoute.useParams();
    return (
      <ChangeProviderPage
        id={provider}
        scope={scopeOf(changeRoute.useSearch())}
      />
    );
  },
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: routeTreeWith(rootRoute, [
    // The AI providers page in the app's settings layout, at its real id, in the same frame.
    real(SettingsRoute, { component: SettingsFrame }),
    real(SettingsProvidersRoute),
    settingsRoute.addChildren([connectRoute, providerRoute, changeRoute]),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => null,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router as never} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
