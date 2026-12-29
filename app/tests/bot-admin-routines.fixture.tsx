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
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { BotRoutinesAndTriggers } from "@/components/bot-admin/routines-and-triggers";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { PageShell } from "@/components/layout/page-shell";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { CALLS, type Call } from "./settings-tool-cards-bot-routines.calls";

/**
 * Screens for bot-admin-routines-layout.test.tsx to load in a browser: Bot Admin's Routines &
 * triggers list for a Bot with every kind of item, the same list for a Bot with none, and
 * `manage_bot_routines`'s cards in a conversation, drawn by the app's own transcript. The list is
 * drawn in the page frame every Bot page uses, where the Bot page's Routines & triggers tab puts it.
 * What the server answers comes from the test's routes.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});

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

function List({ botId }: { botId: string }) {
  return (
    <div className="min-h-svh bg-background text-foreground">
      <PageShell
        description="Everything that starts this Bot on its own, whoever set it up."
        title="Routines & triggers"
      >
        <BotRoutinesAndTriggers botId={botId} />
      </PageShell>
    </div>
  );
}

function Cards() {
  return (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <ChatTranscript
        busy={false}
        messages={CALLS.flatMap(turn)}
        restoring={false}
      />
    </div>
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/sales-desk/routines-and-triggers",
      component: () => <List botId="sales-desk" />,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/quiet/routines-and-triggers",
      component: () => <List botId="quiet" />,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/conversation/bot-routines",
      component: Cards,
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
