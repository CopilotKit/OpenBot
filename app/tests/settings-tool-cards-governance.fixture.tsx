import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import type { WhatIfResult } from "@openbot/shared/what-if";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { NetworkSection } from "@/components/admin/controls/computer-sections";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { TeamApprovalSettings } from "@/components/approvals/team-settings";
import { ActivityRow } from "@/components/bot-profile/activity";
import { ReportListPage } from "@/components/bug-reports/report-list-page";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { Separator } from "@/components/ui/separator";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WhatIfResultView } from "@/components/what-if/what-if-result";
import type { ActivityItem } from "@/lib/bot-lifecycle/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as AuditRoute } from "@/routes/_authed/admin/audit";
import { Route as BoundariesRoute } from "@/routes/_authed/admin/boundaries";
import { Route as RuleRoute } from "@/routes/_authed/admin/boundaries_.$index";
import { CALLS, type Call } from "./settings-tool-cards-governance.calls";

/**
 * The governance tools' cards (manage_approval_rules, manage_boundaries, check_what_if,
 * search_activity) in a real conversation, beside the screens they read and change, for
 * settings-tool-cards-governance-layout.test.tsx to load in a browser.
 *
 * Each conversation is the app's own transcript (`ChatTranscript`) given the messages a turn leaves:
 * a call still waiting on the person, drawn as the approval card from the approvals the test serves,
 * and calls that answered, were refused or broke. That is the same transcript a conversation draws
 * live and after a reload. Beside them, the screens: Admin's Approvals, Boundaries and a rule's
 * page, Computers' Network, Activity and Bug reports are the real screens over the test's API; What
 * would happen's answer and a Bot's Activity sections are the screens' own components given the same
 * answer the card was.
 */
setCurrentOrganization("default");

function turn(call: Call): Message[] {
  const messages: Message[] = [
    { id: `${call.id}-ask`, role: "user", content: call.ask },
    {
      id: `${call.id}-call`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: call.id,
          type: "function",
          function: {
            name: `mcp__openbot-settings__${call.tool}`,
            arguments: JSON.stringify(call.args),
          },
        },
      ],
    },
  ];
  if (call.result !== undefined)
    messages.push({
      id: `${call.id}-result`,
      role: "tool",
      toolCallId: call.id,
      content: call.result,
    });
  return messages;
}

function Conversation() {
  const { scene } = useParams({ strict: false }) as { scene: string };
  const calls = CALLS.filter((call) => call.scene === scene);
  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <ChatTranscript
        busy={false}
        messages={calls.flatMap(turn)}
        restoring={false}
      />
    </div>
  );
}

/** Admin's Approvals, as `routes/_authed/admin/approvals.tsx` draws it for a team. */
function ApprovalsScreen() {
  return (
    <PageShell
      description="Set approval rules for members’ Bots and review requests to use shared accounts."
      title="Approvals"
    >
      <TeamApprovalSettings />
    </PageShell>
  );
}

/** What would happen's answer to the card's question, as the screen draws it once checked. */
const WHAT_IF: WhatIfResult = {
  outcome: "asks",
  decidedBy: "approvals",
  headline: "It asks first: Approvals decides.",
  layers: [
    {
      id: "grant",
      title: "Apps",
      verdict: "allows",
      summary: "Scout can use Gmail.",
      page: "/admin/plugins",
      decides: false,
      unreached: false,
    },
    {
      id: "boundaries",
      title: "Boundaries",
      verdict: "allows",
      summary: "No boundary stops sending email.",
      page: "/admin/boundaries",
      decides: false,
      unreached: false,
    },
    {
      id: "approvals",
      title: "Approvals",
      verdict: "asks",
      summary: "Sending to other people asks every time.",
      basis: "Sending to other people",
      page: "/admin/approvals",
      decides: true,
      unreached: false,
      caveat: "A routine has nobody watching, so the ask waits in Approvals.",
    },
    {
      id: "safety",
      title: "Safety",
      verdict: "allows",
      summary: "Nothing in OpenBot's own safety requirements applies.",
      decides: false,
      unreached: true,
    },
  ],
  notApplicable: [],
  notChecked: ["What the email says", "Who it goes to"],
};

function WhatIfScreen() {
  return (
    <PageShell
      description="Ask what OpenBot would do if a Bot took an action. Every control answers in the order OpenBot checks them, and you see which one decides."
      title="What would happen"
    >
      <PageSection
        description="Each control, in the order OpenBot checks them."
        title="What happens"
      >
        <WhatIfResultView result={WHAT_IF} />
      </PageSection>
    </PageShell>
  );
}

const item = (
  id: string,
  title: string,
  status: string,
  at: string,
  rest: Partial<ActivityItem> = {},
): ActivityItem => ({
  id,
  kind: "handoff",
  title,
  detail: null,
  status,
  at,
  channelId: null,
  needsYou: false,
  stoppable: false,
  cancellable: false,
  ...rest,
});

/** A Bot's Activity page's sections, as `BotActivitySections` lists them, with the card's work. */
const WORK: { title: string; items: ActivityItem[]; live?: boolean }[] = [
  {
    title: "Needs you",
    live: true,
    items: [
      item(
        "h2",
        "Send the renewal reminder to Acme",
        "waiting",
        "2026-12-06T08:40:00.000Z",
        { needsYou: true },
      ),
    ],
  },
  {
    title: "Working",
    live: true,
    items: [
      item(
        "h1",
        "Draft the Q4 board update",
        "running",
        "2026-12-06T09:00:00.000Z",
      ),
    ],
  },
  {
    title: "Scheduled",
    items: [
      item(
        "routine:r1",
        "Weekly pipeline summary",
        "due",
        "2026-12-08T09:00:00.000Z",
        {
          kind: "routine",
        },
      ),
    ],
  },
  {
    title: "Done",
    items: [
      item(
        "h3",
        "Tidy the shared drive's Q3 folder",
        "done",
        "2026-12-05T17:10:00.000Z",
      ),
    ],
  },
];

function BotActivityScreen() {
  return (
    <PageShell
      description="Review the tasks, routines and goals this Bot is running, has scheduled and has finished."
      title="Activity"
    >
      {WORK.map((group) => (
        <PageSection key={group.title} title={group.title}>
          <PageRows>
            {group.items.map((one, index) => (
              <Fragment key={one.id}>
                {index > 0 ? <Separator /> : null}
                <ActivityRow agentId="scout" item={one} live={group.live} />
              </Fragment>
            ))}
          </PageRows>
        </PageSection>
      ))}
    </PageShell>
  );
}

function ComputersNetworkScreen() {
  return (
    <PageShell
      description="See the computers Bots work on, and control where they can connect."
      title="Computers"
    >
      <NetworkSection />
    </PageShell>
  );
}

const component = (route: { options: { component?: unknown } }) =>
  route.options.component as () => ReactNode;

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AdminSidebar />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});
const admin = (path: string, page: () => ReactNode) =>
  createRoute({ getParentRoute: () => adminRoute, path, component: page });

/* The Boundaries screens read their own params, so they are wired under their own ids. */
const wire = (route: unknown, id: string, path: string) =>
  (route as { update: (options: unknown) => never }).update({
    id,
    path,
    getParentRoute: () => adminRoute,
  });

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app-frame",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});
const app = (path: string, page: () => ReactNode) =>
  createRoute({ getParentRoute: () => appRoute, path, component: page });

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    adminRoute.addChildren([
      admin("/approvals", ApprovalsScreen),
      wire(BoundariesRoute, "/boundaries", "/boundaries"),
      wire(RuleRoute, "/boundaries_/$index", "/boundaries/$index"),
      admin("/what-if", WhatIfScreen),
      admin("/audit", component(AuditRoute)),
      admin("/computers", ComputersNetworkScreen),
      admin("/bug-reports", () => <ReportListPage scope="organization" />),
    ]),
    appRoute.addChildren([
      app("/conversation/$scene", Conversation),
      app("/bots/scout/activity", BotActivityScreen),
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
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
