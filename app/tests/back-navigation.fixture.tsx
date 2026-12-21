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
import { PageSection, PageShell } from "@/components/layout/page-shell";
import { KeyboardShortcutRows } from "@/components/settings/keyboard-shortcuts";
import { TooltipProvider } from "@/components/ui/tooltip";
import { channelQueryOptions } from "@/lib/channels/queries";
import { followHistory, useOpensFromHere } from "@/lib/history-trail";
import { AppHotkeys } from "@/lib/hotkeys/app-hotkeys";
import { KEYBOARD_SHORTCUTS_SECTION } from "@/lib/hotkeys/hotkeys";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { LastConversationProvider } from "@/lib/sections";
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
 * Bot's page and its Setup. This is about getting between them. General carries the real Keyboard
 * shortcuts list, which says what the shortcuts that get there are.
 */
setCurrentOrganization("default");

const rootRoute = createRootRoute({
  component: () => (
    <>
      <AppHotkeys />
      <LastConversationProvider>
        <Outlet />
      </LastConversationProvider>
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

/**
 * One conversation, drawn as the app's conversation route frames it (`useOpensFromHere` around its
 * pane), with what a conversation opens pages by: a card's link to a Bot's page, a notice's link to a
 * page with a Back of its own (Setup), and a whole page load (Reconnect's kind). Beside it, outside
 * the pane, the sidebar's way to the same Bot.
 */
function Conversation() {
  const opensFromHere = useOpensFromHere();
  return (
    <div className="flex">
      <nav aria-label="Sidebar" className="flex flex-col gap-2 p-8">
        <Link params={{ agentId: "research" }} to="/bots/$agentId">
          Research Bot in the sidebar
        </Link>
      </nav>
      <div className="contents" onClickCapture={opensFromHere}>
        <Page title="Research">
          <Link to="/settings">Settings</Link>
          <Link params={{ agentId: "research" }} to="/bots/$agentId">
            Open Research Bot
          </Link>
          <Link params={{ agentId: "research" }} to="/bots/$agentId/setup">
            Add a key
          </Link>
          <a href="/memory">Open Memory</a>
          {/* The composer: a shortcut with ⌘ or Ctrl still works while typing in it. */}
          <textarea aria-label="Message" className="border" />
        </Page>
      </div>
    </div>
  );
}

// The conversation's name, as OpenBot has it from the sidebar's list: what its Back is called.
queryClient.setQueryData(channelQueryOptions("c-1").queryKey, {
  name: "Research",
} as never);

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
      component: Conversation,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/$agentId",
      // A Bot's page, which has no Back of its own: it is a place in the sidebar.
      component: () => (
        <PageShell title="Research Bot">
          <p data-page="Research Bot">What it does.</p>
          <Link params={{ agentId: "research" }} to="/bots/$agentId/setup">
            Setup
          </Link>
        </PageShell>
      ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/memory",
      component: () => (
        <PageShell title="Memory">
          <p data-page="Memory">What your Bots remember.</p>
        </PageShell>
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
            {/* The real list, from the shortcuts registry, as General draws it. */}
            <PageSection
              id={KEYBOARD_SHORTCUTS_SECTION}
              title="Keyboard shortcuts"
            >
              <KeyboardShortcutRows />
            </PageSection>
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
