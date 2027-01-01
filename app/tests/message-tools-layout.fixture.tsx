import type { Message } from "@ag-ui/core";
import { frameBrief } from "@openbot/shared/orchestration";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { Composer } from "@/components/channels/composer/composer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { taskListQueryOptions } from "@/lib/tasks/queries";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A conversation in the new design, as a page of its own for message-tools-layout.test.tsx to bundle
 * and load in a browser: a task's thread opened by the Bot's request ("sent by Ledger"), messages
 * over three days, and the message box under it. `window.land()` puts a new reply at the end, as one
 * arriving while the person reads.
 *
 * The days are written off the page's clock at noon, so "Today" and "Yesterday" hold on any day.
 */

const THREAD = "thread-pricing";
const noon = new Date();
noon.setHours(12, 0, 0, 0);
const daysBack = (days: number, hour: number) => {
  const at = new Date(noon);
  at.setDate(noon.getDate() - days);
  at.setHours(hour);
  return at.toISOString();
};

const LONG =
  "Here is where the pricing page stands.\n\nThe three plans are drafted, with the monthly and yearly prices side by side. The comparison table lists every feature once, and the plan that has it. The questions at the foot answer the five things people asked in support last month.\n\nWhat's left is the wording of the yearly discount, and whether the free plan shows at all.";

const opening: Message[] = [
  {
    id: "brief",
    role: "user",
    content: frameBrief(
      "Draft the pricing page: three plans, a comparison table and the common questions.",
    ),
    createdAt: daysBack(12, 9),
  } as Message,
  {
    id: "r1",
    role: "assistant",
    content: LONG,
    createdAt: daysBack(12, 9),
  } as Message,
  {
    id: "u2",
    role: "user",
    content: "Show the yearly price as a saving, not a percentage.",
    createdAt: daysBack(1, 16),
  } as Message,
  {
    id: "r2",
    role: "assistant",
    content:
      "Done. Each plan now says how much a year saves, in the plan's currency, under its yearly price.",
    createdAt: daysBack(1, 16),
  } as Message,
  {
    id: "u3",
    role: "user",
    content: "And keep the free plan, but last.",
    createdAt: daysBack(0, 10),
  } as Message,
  {
    id: "r3",
    role: "assistant",
    content: `${LONG}\n\nThe free plan is now the last column.`,
    createdAt: daysBack(0, 10),
  } as Message,
];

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
  bugReports: true,
});
queryClient.setQueryData(agentListQueryOptions().queryKey, [
  {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    id: "ledger",
    name: "Ledger",
    title: "Finance",
    roleDescription: "Keeps the books.",
    avatarSeed: "ledger",
    finish: "gold",
    visibility: "private",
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
  },
]);
queryClient.setQueryData(taskListQueryOptions().queryKey, [
  {
    id: "task-1",
    agentId: "ledger",
    channelId: "sub-1",
    threadId: THREAD,
    title: "Draft the pricing page",
    why: null,
    origin: "delegated",
    suggestionId: null,
    sourceApp: null,
    sourceLink: null,
    originChannelId: "main-ledger",
    status: "working",
    failure: null,
    failedAt: null,
    next: null,
    resolvedAt: null,
    createdAt: daysBack(12, 9),
    updatedAt: daysBack(12, 9),
  },
]);
document.documentElement.dataset.redesign = "";

declare global {
  interface Window {
    land?: () => void;
  }
}

function Conversation() {
  const [messages, setMessages] = useState(opening);
  window.land = () =>
    setMessages((now) => [
      ...now,
      {
        id: `landed-${now.length}`,
        role: "assistant",
        content: "One more thing: the yearly discount now reads as a saving.",
      },
    ]);
  return (
    <div
      className="bg-background text-foreground"
      data-slot="conversation"
      // The Bot's saved finish on the whole conversation, as the chat's view sets it.
      {...finishAttributes("ledger", "gold")}
      style={{ display: "flex", flexDirection: "column", height: "100dvh" }}
    >
      <div
        data-slot="conversation-transcript"
        style={{ flex: 1, minHeight: 0, position: "relative" }}
      >
        <ChatTranscript
          label="Messages"
          messages={messages}
          restoring={false}
          threadId={THREAD}
        />
      </div>
      <div className="mx-auto w-full max-w-3xl px-4 pb-4">
        <Composer onSubmit={async () => {}} takesPageTyping />
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  const route = createRootRoute({ component: Conversation });
  const router = createRouter({
    routeTree: route,
    history: createMemoryHistory({ initialEntries: ["/channel/sub-1"] }),
  });
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
