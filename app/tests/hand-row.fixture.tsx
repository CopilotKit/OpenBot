import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import {
  DELEGATE_TOOL,
  taskReportMessageId,
} from "@openbot/shared/orchestration";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { ConversationProvider } from "@/lib/copilot/conversation";
import { OrchestrationTools } from "@/lib/copilot/orchestration-tools";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { useWorkDockValue } from "@/lib/requests/drawn-once";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import {
  ASKED,
  DONE_WORDS,
  ENGINEERING,
  LEAD,
  NEEDS_WORDS,
  SALES,
  type TaskKey,
  TITLES,
} from "./hand-row.data";

/**
 * A Bot's conversation in the new design in which it handed work to other Bots, as it is drawn when
 * opened again: each ask, the Bot's line and its `delegate` call, the needs-you line one task posted
 * back, and a result that came back after the person had asked something else. For
 * hand-row.test.tsx to bundle and load in a real browser; the tasks are read from the API the test
 * answers, and Stop goes to it too.
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";
queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(requestKeys.served("default"), true);
queryClient.setQueryData(agentListQueryOptions().queryKey, [
  LEAD,
  SALES,
  ENGINEERING,
] as never);

function handedOut(key: TaskKey): Message[] {
  return [
    { id: `u-${key}`, role: "user", content: ASKED[key] },
    {
      id: `a-${key}`,
      role: "assistant",
      content: "I'll check with them and report back here.",
      toolCalls: [
        {
          id: `call-${key}`,
          type: "function",
          function: {
            name: DELEGATE_TOOL,
            arguments: JSON.stringify({
              title: TITLES[key],
              brief: `${TITLES[key]}, and report back with what you found.`,
            }),
          },
        },
      ],
    },
    {
      id: `r-${key}`,
      role: "tool",
      toolCallId: `call-${key}`,
      content: JSON.stringify({
        taskId: `task-${key}`,
        channelId: `c-${key}`,
        title: TITLES[key],
      }),
    },
  ];
}

const messages: Message[] = [
  ...handedOut("working"),
  ...handedOut("needs"),
  {
    id: taskReportMessageId("needs", "task-needs", "run-1"),
    role: "assistant",
    content: NEEDS_WORDS,
  },
  ...handedOut("done"),
  { id: "u-meanwhile", role: "user", content: "What's on my calendar today?" },
  {
    id: "a-meanwhile",
    role: "assistant",
    content: "Two meetings: design review at 11 and a 1:1 at 3.",
  },
  {
    id: taskReportMessageId("result", "task-done", "run-1"),
    role: "assistant",
    content: DONE_WORDS,
  },
];

function Conversation() {
  // Where the page is, for the test to read after a row is followed.
  const at = useRouterState({ select: (state) => state.location.pathname });
  // The main chat's dock, as channel-chat.tsx has it: it draws what waits on the person.
  const dock = useRequestDock({
    conversationId: "c-main",
    botId: LEAD.id,
    botName: LEAD.name,
    savedFinishOf: () => null,
    active: true,
    allWork: true,
    onReplyMessage: async () => undefined,
  });
  const workDock = useWorkDockValue(dock);
  return (
    <ConversationProvider ask={null} workDock={workDock}>
      <div
        className="flex h-svh flex-col bg-background text-foreground"
        data-at={at}
        data-slot="conversation"
      >
        <ChatTranscript messages={messages} restoring={false} />
        <div className="mx-auto w-full max-w-[896px] px-3 pb-3">
          {dock.dock}
        </div>
      </div>
    </ConversationProvider>
  );
}

const rootRoute = createRootRoute({ component: Conversation });
const router = createRouter({
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/$channelId",
      component: () => null,
    }),
  ]),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <OrchestrationTools />
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
