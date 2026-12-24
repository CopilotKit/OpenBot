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
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { BotRoster } from "@/components/bots/bot-roster";
import { NeedsYouPanel } from "@/components/chief-of-staff/needs-you-panel";
import { WhenItLooksSection } from "@/components/chief-of-staff/settings-page";
import { PageShell } from "@/components/layout/page-shell";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { LookCard } from "@/components/tasks-list/look-card";
import { MorningBriefCard } from "@/components/tasks-list/morning-brief-card";
import { SidebarInset } from "@/components/ui/sidebar";
import { setNeedsYouOpen } from "@/lib/needs-you-panel";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * The Tasks list's screens, as pages of their own for tasks-list-layout.test.tsx to bundle and load
 * in a browser: the Needs you sheet over the Bots page, the Chief of Staff's Settings screen with its
 * Morning brief row, and the morning brief's card in a conversation's column. The real components in the
 * app's real frame (its sidebar and inset panel, as `routes/_authed/_app.tsx` draws them); what the
 * server answers comes from the test's routes.
 */
setCurrentOrganization("default");

/*
 * The Needs you sheet opens from its row at the top of Conversations, which a phone's width keeps in
 * the sidebar's own sheet. The test opens it the way the row does, at every width.
 */
(window as unknown as { openNeedsYou: () => void }).openNeedsYou = () =>
  setNeedsYouOpen(true);

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app-frame",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-auto">
        <Outlet />
      </SidebarInset>
      <NeedsYouPanel />
    </SidebarShell>
  ),
});
const app = (path: string, page: () => ReactNode) =>
  createRoute({ getParentRoute: () => appRoute, path, component: page });

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    appRoute.addChildren([
      app("/bots", () => (
        <PageShell description="Your Bots for everyday work." title="Bots">
          <BotRoster />
        </PageShell>
      )),
      // The Chief of Staff's Settings screen's When it looks section, where the row lives.
      app("/chief-of-staff/settings", () => (
        <PageShell title="Chief of Staff settings">
          <WhenItLooksSection
            chief={{
              botId: "cos",
              name: "Chief of Staff",
              conversationId: "conv_cos",
              checkInId: "chk_cos",
              createdAt: "2026-12-01T09:00:00Z",
              lastRun: null,
              nextSweepAt: new Date(Date.now() + 3_600_000).toISOString(),
              intervalMinutes: 240,
              covered: 3,
            }}
            off={null}
          />
        </PageShell>
      )),
      // The conversation's column: as wide as its messages, the card under the Bot's line.
      app("/channel/conv_cos", () => (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 py-8">
          <p className="text-sm">Good morning. Here is your brief for today.</p>
          <MorningBriefCard briefId="brief_1" />
        </div>
      )),
      // A look's card in the same column, under the line it is said with.
      app("/channel/conv_cos_look", () => (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 py-8">
          <p className="text-sm">I found 4 things that need you.</p>
          <LookCard
            args={{
              lookId: "run_look",
              wake: "event",
              event: { app: "Gmail", name: "A new email arrives in Gmail" },
              at: new Date().toISOString(),
              raised: [
                {
                  entryId: "approval:1",
                  title:
                    "Send the Acme renewal to Dana before her Friday board meeting, with the revised seat count",
                  speed: "now",
                  bots: [
                    {
                      id: "cos",
                      name: "Chief of Staff",
                      avatarSeed: null,
                      role: "holder",
                    },
                    {
                      id: "sales",
                      name: "Sales",
                      avatarSeed: null,
                      role: "origin",
                    },
                  ],
                },
                {
                  entryId: "item:2",
                  title:
                    "Pick a venue for the twelve-person Seattle offsite next month",
                  speed: "today",
                  bots: [
                    {
                      id: "sales",
                      name: "Sales",
                      avatarSeed: null,
                      role: "holder",
                    },
                  ],
                },
                {
                  entryId: "task:4",
                  title:
                    "Refund the three duplicate charges on the Fernhill account",
                  speed: "today",
                  bots: [
                    {
                      id: "support",
                      name: "Support",
                      avatarSeed: null,
                      role: "holder",
                    },
                  ],
                },
              ],
              more: 1,
            }}
          />
        </div>
      )),
      app("/bots/$agentId", () => null),
      app("/channel/$channelId", () => null),
    ]),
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
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
