import type { Message } from "@ag-ui/core";
import { answerMessageId } from "@openbot/shared/handoff-markers";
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
import { agentListQueryOptions } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A Bot's chat in the new design, as a page of its own for reply-model-browser.test.tsx to bundle and
 * load in a browser: three answers, each to a message of the person's, and between them another
 * Bot's answer carried home. Each answer's menu asks the server which model wrote it
 * (listConversationReplyModels), which the test answers at the page's own address.
 *
 * `?before` draws the chat as it was before a reply said its model: no conversation, so no model.
 */

export const CONVERSATION = "conv-ledger";
const THREAD = "thread-ledger";
/** Another Bot's answer, put into this chat by the run that carried it home. */
export const CARRIED = answerMessageId("scout", "run-carried");

const messages: Message[] = [
  {
    id: "u1",
    role: "user",
    content: "What did we spend on travel in November?",
  },
  {
    id: "r1",
    role: "assistant",
    content: "Travel came to 4,120 dollars in November, most of it flights.",
  },
  {
    id: "u2",
    role: "user",
    content: "Ask Scout for the cheapest fare to Berlin.",
  },
  {
    id: "r2-call",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call-1",
        type: "function",
        function: { name: "ask_bot", arguments: '{"bot":"scout"}' },
      },
    ],
  },
  {
    id: "r2-result",
    role: "tool",
    toolCallId: "call-1",
    content: "Asked Scout.",
  },
  {
    id: "r2",
    role: "assistant",
    content: "I've asked Scout. I'll tell you what it finds.",
  },
  {
    id: CARRIED,
    role: "assistant",
    content: "The cheapest fare to Berlin is 212 dollars, on the 14th.",
  },
  { id: "u3", role: "user", content: "Thanks. Book nothing yet." },
  { id: "r3", role: "assistant", content: "Understood. Nothing is booked." },
] as Message[];

const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});
setCurrentOrganization("default");
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  bugReports: !new URLSearchParams(location.search).has("noreports"),
});
const bot = (id: string, name: string, finish: string) => ({
  assignedToMe: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  id,
  name,
  title: "Finance",
  roleDescription: "Keeps the books.",
  avatarSeed: id,
  finish,
  visibility: "private" as const,
  endpoint: null,
  builtIn: false,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
});
queryClient.setQueryData(agentListQueryOptions().queryKey, [
  bot("ledger", "Ledger", "gold"),
  bot("scout", "Scout", "teal"),
]);
document.documentElement.dataset.redesign = "";

const before = new URLSearchParams(location.search).has("before");
const subthread = new URLSearchParams(location.search).has("subthread");

function Chat() {
  return (
    <div
      className="bg-background text-foreground"
      data-slot="conversation"
      {...finishAttributes("ledger", "gold")}
      style={{ display: "flex", flexDirection: "column", height: "100dvh" }}
    >
      <div
        data-slot="conversation-transcript"
        style={{ flex: 1, minHeight: 0, position: "relative" }}
      >
        <ChatTranscript
          label="Messages"
          mainChat={!subthread}
          messages={messages}
          restoring={false}
          threadId={THREAD}
          {...(before ? {} : { conversationId: CONVERSATION })}
        />
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  const route = createRootRoute({ component: Chat });
  const router = createRouter({
    routeTree: route,
    history: createMemoryHistory({
      initialEntries: [`/channel/${CONVERSATION}`],
    }),
  });
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
