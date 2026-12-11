import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { BOT_TEMPLATES } from "@openbot/shared/bot-templates";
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
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ManageSection } from "@/components/bot-profile/manage";
import { SharingSections } from "@/components/bot-profile/sharing";
import { TemplateLibrary } from "@/components/bots/template-library";
import { ReportBugPage } from "@/components/bug-reports/report-bug-page";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { PageShell } from "@/components/layout/page-shell";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentProfile } from "@/lib/agents/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { CALLS, type Call } from "./settings-tool-cards-bots.calls";

/**
 * The Bots settings tools' cards (`manage_bot`, `share_bot`) in a real conversation, beside the
 * screens they change, for settings-tool-cards-bots-layout.test.tsx to load in a browser.
 *
 * Each conversation is the app's own transcript (`ChatTranscript`) given the messages a turn leaves:
 * a call still waiting on the person, which the transcript draws as the approval card from the
 * approvals the test's routes serve, and calls that ran or were refused, with the result the server
 * wrote. That is the same transcript a conversation draws live and after a reload. The screens are
 * the real ones: a Bot page's Manage section and its Sharing page.
 */
setCurrentOrganization("default");

/** Scout after the cards' changes: pinned, published to Sam and Sales, assigned to Sales. */
const SCOUT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: false,
  id: "bot_scout",
  name: "Scout",
  title: "Research",
  roleDescription: "Finds things out and writes them up.",
  avatarSeed: "scout-7",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: true,
  systemOwned: false,
  canManage: true,
  mine: true,
};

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

/** The Bot page's Manage section, as the Bot page lays it out. */
function BotManage() {
  return (
    <PageShell title={SCOUT.name}>
      <ManageSection
        agent={SCOUT}
        onDeleted={() => {}}
        onDuplicated={() => {}}
        onHidden={() => {}}
      />
    </PageShell>
  );
}

/** The Bot's Sharing page. */
function BotSharing() {
  return (
    <PageShell
      description="Choose who can use this Bot. Each person’s conversations with it are private."
      title="Sharing"
    >
      <SharingSections agent={SCOUT} />
    </PageShell>
  );
}

/** The Bots page's Templates tab, beside the cards that list and use its templates. */
function Templates() {
  return (
    <PageShell
      description="Start a new Bot from a template, then change anything before you create it."
      title="Templates"
    >
      <TemplateLibrary
        category={null}
        onCategory={() => {}}
        onSearch={() => {}}
        search=""
        templates={BOT_TEMPLATES}
      />
    </PageShell>
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });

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
    appRoute.addChildren([
      app("/conversation/$scene", Conversation),
      app("/screens/manage", BotManage),
      app("/screens/sharing", BotSharing),
      app("/screens/templates", Templates),
      app("/screens/report-a-bug", () => <ReportBugPage />),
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
