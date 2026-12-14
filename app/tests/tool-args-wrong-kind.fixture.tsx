import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EscalationTool } from "@/lib/copilot/escalation-tool";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A conversation whose Bot asked a question with its `parts` written as a JSON string, as a Bot on
 * OpenBot Cloud did on 13 December 2026, for tool-args-wrong-kind-browser.test.tsx to bundle and
 * load in a real browser. `?live=1` draws the turn still running.
 */
setCurrentOrganization("default");

const ASKED = "Which colour of apple do you prefer?";

const live = new URLSearchParams(location.search).get("live") === "1";

const messages: Message[] = [
  { id: "u1", role: "user", content: "Ask me which apple I like." },
  {
    id: "a1",
    role: "assistant",
    content: "I'll ask you now.",
    toolCalls: [
      {
        id: "call-1",
        type: "function",
        function: {
          name: "ask_person",
          arguments: JSON.stringify({
            question: ASKED,
            parts: JSON.stringify([
              {
                header: "Apple colour",
                question: ASKED,
                options: ["Red", "Green"],
              },
            ]),
          }),
        },
      },
    ],
  },
  ...(live
    ? []
    : [
        {
          id: "t1",
          role: "tool" as const,
          toolCallId: "call-1",
          content: JSON.stringify(
            "That was not put to anybody: say what you need a person to answer.",
          ),
        },
        {
          id: "a2",
          role: "assistant" as const,
          content: "Which colour of apple do you prefer, red or green?",
        },
      ]),
];

function Conversation() {
  return (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <ChatTranscript busy={live} messages={messages} restoring={false} />
    </div>
  );
}

const router = createRouter({
  routeTree: createRootRoute({ component: Conversation }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <EscalationTool />
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
