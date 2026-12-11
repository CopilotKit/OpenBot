import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { BotRoster } from "@/components/bots/bot-roster";
import { PageNewBotSheet } from "@/components/bots/page-new-bot-sheet";
import { PageAddButton, PageShell } from "@/components/layout/page-shell";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import {
  CONVERSATIONS,
  SectionProvider,
  sectionHasPanel,
  useOpenSection,
} from "@/lib/sections";
import { queryClient } from "@/query-client";

/**
 * The app's frame with its real strip, panels and the Bots page's roster, for
 * bots-rail-page-browser.test.tsx to bundle and load in a browser. The frame is drawn as
 * `routes/_authed/_app.tsx` draws it: the open section follows the page, and a section with no panel
 * folds the panel away. The other pages are plain pages with the toggle that opens a narrow
 * window's sheet. What the server answers comes from the test.
 *
 * The page has no sign-in in front of it, so it starts in `default`, the organization the test's
 * routes answer for (preload.ts, which a page loaded in a browser does not run).
 */
setCurrentOrganization("default");

/** The default frame, as `routes/_authed/_app.tsx`'s `AppFrame` draws it. */
function Frame() {
  const { section, show } = useOpenSection();
  return (
    <SidebarShell
      className="h-svh overflow-hidden"
      panel={{
        available: sectionHasPanel(section),
        reveal: () => show(CONVERSATIONS),
      }}
    >
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app-frame",
  component: () => (
    <SectionProvider>
      <Frame />
    </SectionProvider>
  ),
});

const app = (path: string, page: () => ReactNode) =>
  createRoute({ getParentRoute: () => appRoute, path, component: page });

/** A page of the main menu's, by its name: enough to see which page is open. */
const plain = (title: string) => () => (
  <PageShell title={title}>{null}</PageShell>
);

/**
 * The Bots page as `routes/_authed/_app/bots.index.tsx` draws it: its heading, New Bot, its roster,
 * and the New Bot sheet its `?new` opens, which goes to the new Bot's page once it is made.
 */
const botsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/bots",
  validateSearch: z.object({ new: z.boolean().optional() }),
  component: function BotsPage() {
    const { new: creating } = botsRoute.useSearch();
    const navigate = botsRoute.useNavigate();
    return (
      <PageShell
        action={
          <PageAddButton link={{ search: { new: true }, to: "/bots" }}>
            New Bot
          </PageAddButton>
        }
        description="Manage your Bots and access those shared with you."
        title="Bots"
      >
        <BotRoster />
        <PageNewBotSheet
          // `?new` taken away; the fixture's router isn't the app's registered one, so it isn't typed.
          onClose={(replace) => void navigate({ replace, search: {} as never })}
          open={creating === true}
        />
      </PageShell>
    );
  },
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    appRoute.addChildren([
      app("/", plain("Home")),
      botsRoute,
      app("/bots/$agentId", plain("Research Bot")),
      app("/routines", plain("Routines")),
      app("/memory", plain("Memory")),
      app("/skills", plain("Skills")),
      app("/artifacts", plain("Artifacts")),
      app("/connections", plain("Apps")),
      app("/channel/$channelId", plain("Conversation")),
      app("/group/$channelId", plain("Group conversation")),
    ]),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
