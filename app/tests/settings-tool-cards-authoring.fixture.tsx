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
import { createRoot } from "react-dom/client";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { CALLS, type Call } from "./settings-tool-cards-authoring.calls";

/**
 * The authoring settings tools' cards (`create_bot`, `write_skill`) in a real conversation, for
 * settings-tool-cards-authoring-layout.test.tsx to load in a browser. Each conversation is the app's
 * own transcript (`ChatTranscript`) given the messages a turn leaves, in the app's frame: a call
 * waiting on the person (drawn as the approval card from the approvals the test serves), a call still
 * running, and calls that ran or were refused, with the result the server wrote.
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

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    appRoute.addChildren([
      createRoute({
        getParentRoute: () => appRoute,
        path: "/conversation/$scene",
        component: Conversation,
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
