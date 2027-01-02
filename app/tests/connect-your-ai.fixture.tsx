import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { OrganizationBoundary } from "@/components/organizations/organization-boundary";
import { useSwitchOrganization } from "@/components/organizations/use-switch-organization";
import {
  ChangeProviderPage,
  ConnectProviderPage,
  ProviderPage,
} from "@/components/settings/provider-pages";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { ThemeProvider } from "@/components/theme-provider";
import { SidebarInset } from "@/components/ui/sidebar";
import { providerSearch, scopeOf } from "@/lib/ai-connection/paths";
import { aiConnectionKeys } from "@/lib/ai-connection/queries";
import {
  setCurrentOrganization,
  useCurrentOrganizationId,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as OnboardingRoute } from "@/routes/_authed/onboarding";
import { Route as SettingsProvidersRoute } from "@/routes/_authed/settings/providers";
import { Route as SettingsRoute } from "@/routes/_authed/settings/route";
import { real, routeTreeWith, under } from "./real-route-ids";

/**
 * The signed-in gate, onboarding and Settings → AI providers, for connect-your-ai.test.tsx to bundle and
 * load in a browser. The gate is `_authed`'s own `beforeLoad`, and onboarding is its own route, so
 * where a person is sent is what the app does. The app behind the gate is a page that says Home:
 * this is about getting there. What the server answers comes from the test's routes.
 *
 * Started in `default`, the organization those routes answer for, as every test does.
 */
setCurrentOrganization("default");

window.addEventListener("refresh-ai-connections", async () => {
  await queryClient.invalidateQueries({
    queryKey: aiConnectionKeys.list("personal"),
  });
  window.dispatchEvent(new Event("ai-connections-refreshed"));
});

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => <Outlet />,
});

/**
 * Home, with the account menu's switch to another organization: the same hook the menu runs, so a
 * switch goes the way it does in the app (home first, then the app changes over).
 */
function Home() {
  const switching = useSwitchOrganization();
  // Which organization's home this is: the one the app works in.
  const organization = useCurrentOrganizationId();
  return (
    <main>
      <h1 data-app-home="" data-organization={organization}>
        Home
      </h1>
      <button onClick={() => switching.run("acme")} type="button">
        Work in Acme
      </button>
    </main>
  );
}

/**
 * An app's page, as the move's Reconnect opens it (`/connections/<app>`): a stand-in that says which
 * app it is. What matters here is that the gate gets the person to it.
 */
function AppPage() {
  const { key } = useParams({ strict: false }) as { key: string };
  return <h1 data-app-connect={key}>{key}</h1>;
}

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

/**
 * Settings → AI providers' own screens (provider-pages.tsx): Connect another AI, a provider's page and
 * its Change, at the addresses the app gives them, reading `owner=personal` as the app does. This
 * router isn't the app's registered one: each reads its search as the app's does.
 */
function Connect() {
  const search = providerSearch(
    useSearch({ strict: false }) as Record<string, unknown>,
  );
  return <ConnectProviderPage scope={scopeOf(search)} />;
}
function Provider() {
  const { provider } = useParams({ strict: false }) as { provider: string };
  const search = providerSearch(
    useSearch({ strict: false }) as Record<string, unknown>,
  );
  return (
    <ProviderPage
      connected={search.connected}
      id={provider}
      scope={scopeOf(search)}
    />
  );
}
function Change() {
  const { provider } = useParams({ strict: false }) as { provider: string };
  const search = providerSearch(
    useSearch({ strict: false }) as Record<string, unknown>,
  );
  return <ChangeProviderPage id={provider} scope={scopeOf(search)} />;
}

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: routeTreeWith(rootRoute, [
    // The app's own gate, as it runs in front of every signed-in page, and the app's own boundary:
    // built again for each organization, and the gates decide again in it.
    real(AuthedRoute, {
      take: ["beforeLoad"],
      component: () => (
        <OrganizationBoundary>
          <Outlet />
        </OrganizationBoundary>
      ),
    }),
    real(OnboardingRoute, { take: "all" }),
    under(AuthedRoute, { path: "/connections/$key", component: AppPage }),
    under(AuthedRoute, { path: "/", component: Home }),
    real(SettingsRoute, { component: SettingsFrame }),
    real(SettingsProvidersRoute),
    under(SettingsRoute, {
      path: "/providers/new",
      validateSearch: providerSearch,
      component: Connect,
    }),
    under(SettingsRoute, {
      path: "/providers/$provider",
      validateSearch: providerSearch,
      component: Provider,
    }),
    under(SettingsRoute, {
      path: "/providers/$provider/change",
      validateSearch: providerSearch,
      component: Change,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/sign",
      component: () => <h1 data-sign-in="">Sign in</h1>,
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
