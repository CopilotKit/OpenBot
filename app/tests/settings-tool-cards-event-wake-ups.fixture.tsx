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
import { AppAccessCard } from "@/components/channels/app-access-card";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { transcriptColumn } from "@/components/channels/conversation-columns";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { CALLS, type Call } from "./settings-tool-cards-event-wake-ups.calls";

/**
 * Two conversations for settings-tool-cards-event-wake-ups-layout.test.tsx to load in a browser:
 * `manage_event_wake_ups`'s cards (a condition set on an event waiting on the person, then done; the
 * list; a test; a refusal; one removed), drawn by the app's own transcript from the messages a turn
 * leaves, as live and after a reload; and the card for an app on a shared account that reaches more
 * people than an admin approved, with Request approval for the Bot's owner. What the server answers
 * comes from the test's routes.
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

function WakeUps() {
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

function SharedAccount() {
  return (
    <div className="h-svh overflow-auto bg-background text-foreground">
      <div className={`${transcriptColumn} flex flex-col gap-2 py-6`}>
        <p className="text-sm">
          Gmail is on your organization's shared account, and I reach more
          people than an admin approved for it.
        </p>
        <AppAccessCard
          prompt={{
            serverId: "composio-gmail",
            title: "Gmail",
            message:
              "Gmail is on your organization's shared account, and this Bot reaches more people than an admin approved.",
            agentId: "bot-scout",
            reason: "connect",
            blocked: true,
          }}
        />
      </div>
    </div>
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/conversation/wake-ups",
      component: WakeUps,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/conversation/shared-account",
      component: SharedAccount,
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
