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
import { CALLS as AUTHORING } from "./settings-tool-cards-authoring.calls";
import { CALLS, type Call } from "./settings-tool-cards-github.calls";

/**
 * The GitHub code tools' cards (`get_code_from_github`, `save_code_to_github`) in a real
 * conversation, for settings-tool-cards-github-layout.test.tsx to load in a browser. Each
 * conversation is the app's own transcript (`ChatTranscript`) given the messages a turn leaves, in
 * the app's frame: saves waiting on the person (drawn as the approval card from the approvals the
 * test serves), calls still running, and calls that ran, were refused or failed, with the result the
 * server wrote. The `beside` scene draws an existing settings card (a Bot made, from the authoring
 * fixture) above a save, to look at the two side by side.
 */
setCurrentOrganization("default");

type Drawn = Pick<Call, "id" | "ask" | "args" | "result"> & { tool: string };

function turn(call: Drawn): Message[] {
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

function callsOf(scene: string): Drawn[] {
  if (scene === "beside")
    return [
      ...AUTHORING.filter((call) => call.id === "call-create-public"),
      ...CALLS.filter((call) => call.id === "call-save-new-done"),
    ];
  return CALLS.filter((call) => call.scene === scene);
}

function Conversation() {
  const { scene } = useParams({ strict: false }) as { scene: string };
  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <ChatTranscript
        busy={false}
        messages={callsOf(scene).flatMap(turn)}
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
