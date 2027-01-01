import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import {
  DELEGATE_TOOL,
  taskReportMessageId,
} from "@openbot/shared/orchestration";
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
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { MainChatHeading } from "@/components/main-chat/main-chat-heading";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentChannel } from "@/lib/channels/queries";
import { ConversationProvider } from "@/lib/copilot/conversation";
import { OrchestrationTools } from "@/lib/copilot/orchestration-tools";
import { deploymentKeys } from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { useWorkDockValue } from "@/lib/requests/drawn-once";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { MAIN, QUESTION, SUBTHREAD, TASK, TITLE } from "./work-item.data";

/**
 * A Bot's main chat in the new design while work it handed out waits on the person, for
 * work-item.test.tsx to load in a real browser: the Bot's turn that started the work (its
 * `delegate` call and the work item it draws), the line the task posts when it needs the person, and
 * the decision dock above the message box, as the conversation screen hands the dock on
 * (channel-chat.tsx). The server is the test's: it answers the open request, the task and the
 * subthread as the API does.
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(requestKeys.served("default"), true);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: true,
  edition: "team",
  mainConversations: true,
});

const BOT = { id: "ledger", name: "Ledger", seed: "ledger", finish: null };

const CHANNEL: AgentChannel = {
  id: MAIN,
  name: "Ledger",
  agentIds: [BOT.id],
  threadId: "thread-main",
  active: true,
  lastMessageAt: null,
  main: true,
} as AgentChannel;

const MESSAGES: Message[] = [
  {
    id: "u-doors",
    role: "user",
    content: "Can you check what time doors open for the show?",
  },
  {
    id: "a-doors",
    role: "assistant",
    content: "On it. I've started a task for that.",
    toolCalls: [
      {
        id: "call-doors",
        type: "function",
        function: {
          name: DELEGATE_TOOL,
          arguments: JSON.stringify({
            title: TITLE,
            brief: "Find tonight's doors time and report back.",
          }),
        },
      },
    ],
  },
  {
    id: "r-doors",
    role: "tool",
    toolCallId: "call-doors",
    content: JSON.stringify({
      taskId: TASK,
      channelId: SUBTHREAD,
      title: TITLE,
    }),
  },
  // What the task posts once it needs the person: the dock asks it, so the chat draws nothing here.
  {
    id: taskReportMessageId("needs", TASK, "run-1"),
    role: "assistant",
    content: `Waiting for your answer: ${QUESTION}`,
  },
];

function Conversation() {
  const dock = useRequestDock({
    conversationId: MAIN,
    botId: BOT.id,
    botName: BOT.name,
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
        data-slot="conversation"
        {...finishAttributes(BOT.seed, BOT.finish)}
      >
        <div
          className="@container/conversation-header sticky top-0 flex min-h-12 flex-row items-center justify-between gap-2 px-3 py-2 md:min-h-14 md:px-5"
          data-slot="conversation-header"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <MainChatHeading bot={BOT} channel={CHANNEL} />
          </div>
        </div>
        <div className="flex min-h-0 flex-1">
          <ChatTranscript
            busy={false}
            label={`Chat with ${BOT.name}`}
            messages={MESSAGES}
            restoring={false}
          />
        </div>
        <div className="mx-auto w-full max-w-[896px] px-3 pb-3">
          {dock.dock}
          <div
            className="h-[54px] rounded-composer border border-border"
            data-slot="composer-stand-in"
          />
        </div>
      </div>
    </ConversationProvider>
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: Conversation,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/$channelId",
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/$agentId/settings",
      component: () => null,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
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
