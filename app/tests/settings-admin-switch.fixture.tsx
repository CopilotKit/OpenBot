import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { PageShell } from "@/components/layout/page-shell";
import { TooltipProvider } from "@/components/ui/tooltip";
import { followHistory } from "@/lib/history-trail";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { LastConversationProvider } from "@/lib/sections";
import { queryClient } from "@/query-client";
import { Route as BotAdminRoute } from "@/routes/_authed/_app/bot-admin";
import { Route as AdminRoute } from "@/routes/_authed/admin/route";
import { Route as SettingsRoute } from "@/routes/_authed/settings/route";

/**
 * Settings and Admin in their real frames, with their real sidebars, for
 * settings-admin-switch-browser.test.tsx to bundle and load in a browser. The router is a
 * browser-history router, followed as the app's is (`router.tsx`), so Chats can return through
 * the browser's own history. The app's own pages are stand-ins that say their names: Conversations
 * (home) and one conversation, which opens Settings.
 *
 * Admin's gate (`adminGate`) is the server's and the router's, not the sidebar's, so it is left out:
 * the test asks whether the sidebar offers Admin, by the person's role, not whether Admin opens.
 */
setCurrentOrganization("default");

const rootRoute = createRootRoute({
  component: () => (
    <LastConversationProvider>
      <Outlet />
    </LastConversationProvider>
  ),
});

function Page({
  title,
  children,
}: {
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <main className="flex flex-col gap-3 p-8">
      <h1 className="font-semibold text-2xl" data-page={title}>
        {title}
      </h1>
      {children}
    </main>
  );
}

const framed = (title: string) => () => (
  <PageShell title={title}>
    <p data-page={title}>The page</p>
  </PageShell>
);

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsRoute.options.component,
});

const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin",
  component: AdminRoute.options.component,
});

const botAdminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/bot-admin",
  component: BotAdminRoute.options.component,
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => (
        <Page title="Conversations">
          <Link params={{ channelId: "c-1" }} to="/channel/$channelId">
            Research
          </Link>
        </Page>
      ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/$channelId",
      component: () => (
        <Page title="Research">
          <Link to="/settings">Settings</Link>
        </Page>
      ),
    }),
    settingsRoute.addChildren([
      createRoute({
        getParentRoute: () => settingsRoute,
        path: "/",
        component: framed("General"),
      }),
      createRoute({
        getParentRoute: () => settingsRoute,
        path: "/notifications",
        component: framed("Notifications"),
      }),
    ]),
    botAdminRoute.addChildren([
      createRoute({
        getParentRoute: () => botAdminRoute,
        path: "/",
        component: framed("Bot administration"),
      }),
    ]),
    adminRoute.addChildren([
      createRoute({
        getParentRoute: () => adminRoute,
        path: "/",
        component: framed("Admin overview"),
      }),
      createRoute({
        getParentRoute: () => adminRoute,
        path: "/people",
        component: framed("People"),
      }),
    ]),
  ]),
});

followHistory(router);

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
