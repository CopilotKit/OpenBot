import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { CallbackTokenPanel } from "@/components/agents/callback-token-panel";
import { HandoffPanel } from "@/components/agents/handoff-panel";
import { AppsSections, SkillsSections } from "@/components/bot-profile/access";
import { PageSection, PageShell } from "@/components/layout/page-shell";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { UpdateBanner } from "@/components/layout/update-banner";
import { RoutineRoutePage } from "@/components/routines/routine-page";
import { LearningReview } from "@/components/settings/learning-review";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { ThisComputerSections } from "@/components/settings/this-computer-sections";
import { SkillAgents } from "@/components/skills/skill-agents";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentQueryOptions } from "@/lib/agents/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { skillListQueryOptions } from "@/lib/skills/queries";
import { queryClient } from "@/query-client";
import { LearningPage } from "@/routes/_authed/admin/learning";

/**
 * The screens whose presses presses-at-once-browser.test.tsx times, as pages of their own for it to
 * bundle and load in a browser, each in a frame like the app's own:
 *
 * - `/bots/planner/setup`: a Bot's Setup, with its key for tools and the Bots it can ask;
 * - `/bots/expenses/access`: a Bot's Skills and access, with Your apps and Your skills;
 * - `/skills/tide-report`: a skill's page, with the Bots of yours that carry it;
 * - `/routines/schedules/routine-1`: a routine's page, with Run now;
 * - `/skills`: the Learning part of Skills, with Learn now, a proposal to approve and Approve new
 *   skills automatically;
 * - `/admin/learning`: Admin → Automatic learning, with Learn now and a proposal to approve;
 * - `/settings/computer`: Settings → Computer's This computer, with the update banner over it.
 *
 * What the server answers, and when, comes from the test. Inside OpenBot Desktop the desktop app
 * answers This computer through the IPC Tauri injects (`__TAURI_INTERNALS__`); here that IPC hands
 * each command to the test's server too, at `/api/desktop/<command>`, so the test can hold the
 * desktop app's answer as it holds the server's. A command that reads is a GET, one that acts a POST;
 * a refusal rejects with the app's sentence as a plain string, as Tauri's does.
 */
setCurrentOrganization("default");

/** The desktop app's commands that only read, which the test answers as reads. */
const READS = new Set([
  "status",
  "update_offer",
  "usage_data",
  "connection",
  "ai_connection",
]);

if (location.pathname.startsWith("/settings/computer"))
  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ =
    {
      transformCallback: () => 0,
      invoke: async (command: string, args?: Record<string, unknown>) => {
        const name = command.replace("plugin:openbot-desktop|", "");
        const reads =
          READS.has(name) ||
          (name === "intelligence" && args?.action === "status");
        const query = new URLSearchParams({
          args: JSON.stringify(args ?? {}),
        });
        const answer = await fetch(`/api/desktop/${name}?${query}`, {
          method: reads ? "GET" : "POST",
          headers: { "content-type": "application/json" },
          body: reads ? undefined : JSON.stringify(args ?? {}),
        });
        const text = await answer.text();
        if (!answer.ok) throw text;
        return text === "" ? null : JSON.parse(text);
      },
    };

/** A Bot's Skills and access, drawn from the Bot as it is read, as its page draws them. */
function Access({ agentId }: { agentId: string }) {
  const agent = useQuery(agentQueryOptions(agentId));
  if (!agent.data) return null;
  return (
    <>
      <AppsSections agent={agent.data} />
      <SkillsSections agent={agent.data} />
    </>
  );
}

/** A skill's Bots, with which carry it from the skills list, as the skill's page reads it. */
function SkillBots({ slug }: { slug: string }) {
  const skills = useQuery(skillListQueryOptions());
  const skill = skills.data?.find((each) => each.slug === slug);
  if (!skill) return null;
  return (
    <PageSection title="Bots">
      <SkillAgents grantedTo={skill.grantedTo} slug={skill.slug} />
    </PageSection>
  );
}

/** A Bot's key for tools, drawn from the Bot as it is read, as Setup draws it. */
function KeyForTools({ agentId }: { agentId: string }) {
  const agent = useQuery(agentQueryOptions(agentId));
  if (!agent.data) return null;
  return (
    <PageSection title="Connection">
      <CallbackTokenPanel
        agentId={agent.data.id}
        fromOpenBot={agent.data.keyFromOpenBot === true}
        hasToken={agent.data.hasCallbackToken}
      />
    </PageSection>
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_authed",
});

/** A frame like the app's own: its sidebar and the inset panel the page scrolls in. */
const frame = (sidebar: React.ReactNode) => () => (
  <SidebarShell className="h-svh overflow-hidden">
    {sidebar}
    <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
      <Outlet />
    </SidebarInset>
  </SidebarShell>
);

/** A page these screens link to and never open. */
const elsewhere = (parent: () => unknown, path: string) =>
  createRoute({
    getParentRoute: parent as () => typeof authedRoute,
    path,
    component: () => null,
  });

const adminRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "admin",
  component: frame(<AdminSidebar />),
});

const settingsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "settings",
  component: frame(<SettingsSidebar />),
});

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([
      createRoute({
        getParentRoute: () => authedRoute,
        path: "/bots/$agentId/setup",
        component: () => (
          <div className="h-svh overflow-auto bg-background text-foreground">
            <PageShell title="Setup">
              <KeyForTools agentId="planner" />
              <HandoffPanel agentId="planner" />
            </PageShell>
          </div>
        ),
      }),
      createRoute({
        getParentRoute: () => authedRoute,
        path: "/bots/$agentId/access",
        component: () => (
          <div className="h-svh overflow-auto bg-background text-foreground">
            <PageShell title="Skills and access">
              <Access agentId="expenses" />
            </PageShell>
          </div>
        ),
      }),
      createRoute({
        getParentRoute: () => authedRoute,
        path: "/skills/$slug",
        component: () => (
          <div className="h-svh overflow-auto bg-background text-foreground">
            <PageShell title="Tide report">
              <SkillBots slug="tide-report" />
            </PageShell>
          </div>
        ),
      }),
      createRoute({
        getParentRoute: () => authedRoute,
        path: "/routines/schedules/$routineId",
        component: () => (
          <div className="flex h-svh flex-col bg-background text-foreground">
            <RoutineRoutePage routineId="routine-1" />
          </div>
        ),
      }),
      createRoute({
        getParentRoute: () => authedRoute,
        path: "/skills",
        component: () => (
          <div className="h-svh overflow-auto bg-background text-foreground">
            <PageShell title="Skills">
              <PageSection title="Learning">
                <LearningReview />
              </PageSection>
            </PageShell>
          </div>
        ),
      }),
      adminRoute.addChildren([
        createRoute({
          getParentRoute: () => adminRoute,
          path: "/learning",
          component: LearningPage,
        }),
      ]),
      settingsRoute.addChildren([
        createRoute({
          getParentRoute: () => settingsRoute,
          path: "/computer",
          component: () => (
            <div className="flex h-full min-h-0 flex-col">
              <UpdateBanner />
              <div className="min-h-0 flex-1 overflow-auto">
                <PageShell title="Computer">
                  <ThisComputerSections />
                </PageShell>
              </div>
            </div>
          ),
        }),
      ]),
      elsewhere(() => authedRoute, "/bots"),
      elsewhere(() => authedRoute, "/bots/$agentId"),
      elsewhere(() => authedRoute, "/channel/$channelId"),
      elsewhere(() => authedRoute, "/routines"),
      elsewhere(() => authedRoute, "/routines/schedules/$routineId/edit"),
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
