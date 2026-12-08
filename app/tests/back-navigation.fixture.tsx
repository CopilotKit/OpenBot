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
import { AppHotkeys } from "@/lib/hotkeys/app-hotkeys";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as SettingsRoute } from "@/routes/_authed/settings/route";

/**
 * The app's ways back, for back-navigation.test.tsx to bundle and load in a browser: the app-wide
 * shortcuts (`AppHotkeys`, as `_authed` mounts it), Settings' own frame with its real sidebar and
 * its "Back to app" (`routes/_authed/settings/route.tsx`), and a page drawn in `PageShell` with a
 * Back that names where it goes. The router is a browser-history router, followed as the app's is
 * (`router.tsx`), so Back, Forward and a reload are the browser's own.
 *
 * The app's pages are stand-ins that say their names: Conversations (home), one conversation, a
 * Bot's page and its Setup. This is about getting between them.
 */
setCurrentOrganization("default");

const rootRoute = createRootRoute({
  component: () => (
    <>
      <AppHotkeys />
      <Outlet />
    </>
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

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsRoute.options.component,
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
          <Link params={{ agentId: "research" }} to="/bots/$agentId">
            Research Bot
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
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/$agentId",
      component: () => (
        <Page title="Research Bot">
          <Link params={{ agentId: "research" }} to="/bots/$agentId/setup">
            Setup
          </Link>
        </Page>
      ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/$agentId/setup",
      component: () => (
        <PageShell
          backButton={{
            label: "Research Bot",
            linkProps: {
              params: { agentId: "research" },
              to: "/bots/$agentId",
            },
          }}
          title="Setup"
        >
          <p data-page="Setup">Its name and instructions.</p>
        </PageShell>
      ),
    }),
    settingsRoute.addChildren([
      createRoute({
        getParentRoute: () => settingsRoute,
        path: "/",
        component: () => (
          <PageShell title="General">
            <p data-page="General">The page</p>
          </PageShell>
        ),
      }),
      createRoute({
        getParentRoute: () => settingsRoute,
        path: "/notifications",
        component: () => (
          <PageShell title="Notifications">
            <p data-page="Notifications">The page</p>
          </PageShell>
        ),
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
