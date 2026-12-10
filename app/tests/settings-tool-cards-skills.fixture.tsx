import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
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
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SkillPage } from "@/components/manage/skill-page";
import { SkillsSettingsPage } from "@/components/skills/skills-settings-page";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentKeys } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as MemoryRoute } from "@/routes/_authed/_app/memory";
import { Route as MemoryImportRoute } from "@/routes/_authed/_app/memory_.import";
import { Route as LearningRoute } from "@/routes/_authed/admin/learning";
import { CALLS, type Call } from "./settings-tool-cards-skills.calls";

/**
 * The skills, learning and memory settings tools' cards in a real conversation, beside the screens
 * they match, for settings-tool-cards-skills-layout.test.tsx to load in a browser.
 *
 * Each conversation is the app's own transcript (`ChatTranscript`) given the messages a turn leaves:
 * a call still waiting on the person, which the transcript draws as the approval card from the
 * approvals the test's routes serve, and calls that ran, were refused or broke, with the result the
 * server wrote. That is the same transcript a conversation draws live and after a reload. The
 * screens are the real ones (Skills, a skill's page, Memory, Admin's Automatic learning), reading
 * the answers the test serves.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
});

const bot = (id: string, name: string, title: string) => ({
  id,
  name,
  title,
  roleDescription: `${title}.`,
  avatarSeed: id.replace(/^bot-/, ""),
  visibility: "private",
  hidden: false,
  pinned: false,
  systemOwned: false,
  packageBotId: null,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  canManage: true,
  mine: true,
  assignedToMe: false,
  builtIn: false,
  runsOnOpenBotModel: true,
  defaultModel: null,
  keyFromOpenBot: false,
  isolationActive: false,
  isolationOffReason: null,
});
const BOTS = [
  bot("bot-scout", "Scout", "Research lead"),
  bot("bot-ledger", "Ledger", "Finance"),
  bot("bot-atlas", "Atlas", "Operations"),
];
queryClient.setQueryData(agentKeys.list(false), BOTS as never);
queryClient.setQueryData(agentKeys.list(true), [] as never);

/** The messages one call leaves: the person's ask, the Bot's call, and its result when it has one. */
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

function Skill() {
  const { slug } = useParams({ strict: false }) as { slug: string };
  return <SkillPage place="you" slug={slug} />;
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

const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "admin-frame",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AdminSidebar />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    appRoute.addChildren([
      app("/conversation/$scene", Conversation),
      app("/skills", () => <SkillsSettingsPage creating={false} />),
      app("/skills/$slug", Skill),
      app("/memory", MemoryRoute.options.component as () => ReactNode),
      app(
        "/memory/import",
        MemoryImportRoute.options.component as () => ReactNode,
      ),
    ]),
    adminRoute.addChildren([
      createRoute({
        getParentRoute: () => adminRoute,
        path: "/admin/learning",
        component: LearningRoute.options.component as () => ReactNode,
      }),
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
