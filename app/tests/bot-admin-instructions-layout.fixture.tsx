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
import { DefaultModelSection } from "@/components/bot-profile/default-model";
import { BotPage } from "@/components/bot-profile/bot-tabs";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { PageShell } from "@/components/layout/page-shell";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { type Call, CALLS } from "./bot-admin-instructions-cards.calls";
import { DEAL_DESK } from "./bot-admin-instructions-layout.api";

/**
 * Bot Admin's Instructions & skills tab, its Allowed models, and their tools' cards in a real
 * conversation, for bot-admin-instructions-layout.test.tsx to load in a browser.
 *
 * The tab is the real Bot page with its tabs; the cards are the app's own transcript given the
 * messages a turn leaves, the same transcript a conversation draws live and after a reload.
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
  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <ChatTranscript
        busy={false}
        messages={CALLS.filter((call) => call.scene === scene).flatMap(turn)}
        restoring={false}
      />
    </div>
  );
}

/** The Bot page's Instructions & skills tab, as its route draws it. */
function Instructions() {
  return (
    <BotPage agentId={DEAL_DESK.id} tab="instructions" width="wide">
      {() => <InstructionsSkillsTab botId={DEAL_DESK.id} />}
    </BotPage>
  );
}

/** The Bot's Model section, with Allowed models under Default model. */
function Models() {
  return (
    <PageShell title={DEAL_DESK.name}>
      <DefaultModelSection
        agent={DEAL_DESK}
        onSave={async () => {}}
        saving={false}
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
      app("/bots/$agentId/instructions", Instructions),
      app("/screens/models", Models),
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
