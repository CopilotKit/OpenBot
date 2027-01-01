import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { JOIN_CALLS, type JoinCall } from "./join-request-cards.calls";

/**
 * The cards for requests to join an organization in a real conversation, for
 * join-request-cards-layout.test.tsx to load in a browser: an admin's (`/conversation/admin`) and a
 * member's (`/conversation/member`). Each is the app's own transcript given the messages a turn
 * leaves, as a conversation draws them live and after a reload; a call still waiting is drawn as its
 * approval card, from the approvals the test's routes serve.
 */
setCurrentOrganization("default");

function turn(call: JoinCall): Message[] {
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
    <div className="mx-auto flex min-h-svh max-w-3xl flex-col bg-background p-4 text-foreground">
      <ChatTranscript
        busy={false}
        messages={JOIN_CALLS.filter((call) => call.scene === scene).flatMap(
          turn,
        )}
        restoring={false}
      />
    </div>
  );
}

const rootRoute = createRootRoute();
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/conversation/$scene",
      component: Conversation,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <ThemeProvider>
          <TooltipProvider>
            <RouterProvider router={router as never} />
          </TooltipProvider>
        </ThemeProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
