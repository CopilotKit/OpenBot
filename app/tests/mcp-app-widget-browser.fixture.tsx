// First, as main.tsx has it: the page enforces Trusted Types, as the app's index.html does.
import "@/lib/trusted-types";
import type { Message } from "@ag-ui/core";
import { CopilotChatConfigurationProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { Composer } from "@/components/channels/composer/composer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ConversationProvider } from "@/lib/copilot/conversation";
import { CopilotProvider } from "@/lib/copilot/provider";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";

/**
 * A conversation where the Bot used the weather app's `get_forecast`, whose widget the server
 * streamed as an `mcp-apps` activity, as a page of its own for mcp-app-widget-browser.test.tsx to
 * load in a real browser. The transcript the app draws, through the app's own CopilotKit provider
 * (`CopilotProvider`, which registers the renderers), with the conversation's message box under it.
 *
 * The call's result is the real server's, handed in by the test (`window.__mcpResult`). Every
 * request the page makes goes to the test, which answers the widget's own as OpenBot's API does.
 */

declare global {
  interface Window {
    __mcpResult: Record<string, unknown>;
    __sent: string[];
  }
}

setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });
window.__sent = [];

const realFetch = window.fetch.bind(window);
window.fetch = (async (
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
) => {
  const url = new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
    location.origin,
  );
  const approvals = approvalInboxResponse(url.pathname, {
    enabled: false,
    requests: [],
    rules: [],
    teamRules: [],
    questions: [],
  });
  if (approvals) return approvals;
  if (url.pathname === "/api/v2/organizations/default/apps")
    return Response.json({
      apps: [{ id: "weather", title: "Weather", logo: null }],
      nextCursor: null,
    });
  // The widget's requests, and anything else, go to the test.
  return realFetch(input, init);
}) as typeof fetch;

const THREAD = "thread-weather";

const TURN: Message[] = [
  {
    id: "user-1",
    role: "user",
    content: "What's the weather in Lisbon today?",
  },
  {
    id: "assistant-1",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call-1",
        type: "function",
        function: {
          name: "mcp__weather__get_forecast",
          arguments: JSON.stringify({ city: "Lisbon" }),
        },
      },
    ],
  },
  {
    id: "tool-1",
    role: "tool",
    toolCallId: "call-1",
    content: "Lisbon: 21°C and sunny.",
  },
  {
    id: "activity-1",
    role: "activity",
    activityType: "mcp-apps",
    content: {
      result: window.__mcpResult,
      resourceUri: "ui://weather/forecast.html",
      serverHash: "weather",
      serverId: "weather",
      toolInput: { city: "Lisbon" },
      botId: "bot-1",
      toolName: "get_forecast",
      toolCallId: "call-1",
    },
  } as Message,
  {
    id: "assistant-2",
    role: "assistant",
    content: "It's 21°C and sunny in Lisbon today.",
  },
];

function Page() {
  return (
    <CopilotProvider>
      <TooltipProvider>
        <CopilotChatConfigurationProvider agentId="bot-1" threadId={THREAD}>
          <ConversationProvider ask={null} id="conversation-weather">
            <main className="flex h-svh flex-col bg-background text-foreground">
              <div className="min-h-0 flex-1">
                <ChatTranscript
                  busy={false}
                  messages={TURN}
                  restoring={false}
                  threadId={THREAD}
                />
              </div>
              <div className="mx-auto w-full max-w-3xl p-4">
                <Composer
                  compact
                  onSubmit={(draft) => {
                    window.__sent.push(draft.text);
                  }}
                  prefillThreadId={THREAD}
                />
              </div>
            </main>
          </ConversationProvider>
        </CopilotChatConfigurationProvider>
      </TooltipProvider>
    </CopilotProvider>
  );
}

const router = createRouter({
  routeTree: createRootRoute({ component: Page }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
