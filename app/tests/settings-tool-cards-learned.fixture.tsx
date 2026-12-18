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
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { InstructionsSkillsTab } from "@/components/bot-admin/instructions-skills/tab";
import { useLearnedRoot } from "@/components/bot-admin/learned-tree";
import { BotPage } from "@/components/bot-profile/bot-tabs";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentKeys } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { CALLS, type Call } from "./settings-tool-cards-learned.calls";

/**
 * Bot admin's learned-skill cards in a real conversation, beside the learned/ folder they match, for
 * settings-tool-cards-learned-layout.test.tsx to load in a browser.
 *
 * Each conversation is the app's own transcript (`ChatTranscript`) given the messages a turn leaves:
 * a call waiting on the person, drawn as the approval card from the approvals the test serves, and
 * calls that ran or were refused, with the result the server wrote. The learned/ folder is the real
 * root, reading the answers the test serves.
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

const DEAL_DESK = {
  id: "bot-dealdesk",
  name: "Deal Desk",
  title: "Deals",
  roleDescription: "Reviews the pipeline and flags risky deals.",
  avatarSeed: "dealdesk",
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
};
queryClient.setQueryData(agentKeys.list(false), [DEAL_DESK] as never);
queryClient.setQueryData(agentKeys.list(true), [] as never);
// The Bot itself, as getBot answers it: Instructions & skills reads it for whether the person may edit.
queryClient.setQueryData(agentKeys.detail(DEAL_DESK.id), DEAL_DESK as never);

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

/**
 * The learned/ folder as the Bot's Instructions & skills tab draws it, after determined/, on the Bot's
 * page as its route draws it (bots.$agentId.instructions.tsx).
 */
function Learned() {
  const learned = useLearnedRoot(DEAL_DESK.id);
  return (
    <BotPage agentId={DEAL_DESK.id} tab="instructions" width="wide">
      {() =>
        learned ? (
          <InstructionsSkillsTab botId={DEAL_DESK.id} extraRoots={[learned]} />
        ) : null
      }
    </BotPage>
  );
}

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
      app("/bots/$agentId/skills", Learned),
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
