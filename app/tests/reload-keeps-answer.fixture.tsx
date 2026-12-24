import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ChannelChat } from "@/components/channels/channel-chat";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  type AuthenticatedUser,
  currentUserQueryOptions,
} from "@/lib/auth/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * One conversation, opened as a page reloaded a moment after its Bot answered, for
 * reload-keeps-answer-browser.test.tsx to bundle and load in a browser. Drawn as the app is
 * (main.tsx), under StrictMode, so in development each effect runs twice as it mounts. The sidebar's
 * list of conversations arrives a moment after the conversation is drawn, as after a reload, with
 * the Bot's answer as this conversation's last line. What the server and the gateway answer comes
 * from the test.
 */
setCurrentOrganization("default");

const CONVERSATION: AgentChannel = {
  id: "seed-order",
  name: "Fernhill Scout",
  agentIds: ["seed-bot"],
  threadId: "seed-thread",
  active: true,
  lastMessageAt: "2026-12-01T05:46:50.000Z",
};

const DANA: AuthenticatedUser = {
  id: "dana",
  email: "dana.reyes@northwind.example",
  name: "Dana Reyes",
  role: "admin",
  onboarding: null,
  openbotVersion: "v1.2.4",
  providers: [],
};
queryClient.setQueryData(currentUserQueryOptions().queryKey, DANA);
queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });

const ANSWER_LINE =
  "I placed the order for 2 packets of Moonglow tomato. The order number is FS-61907.";

// The sidebar's list, a moment after the conversation is drawn.
setTimeout(() => {
  queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...CONVERSATION,
            summary: "Seed order",
            lastMessage: ANSWER_LINE,
            lastMessageAgentId: "seed-bot",
            createdAt: "2026-12-01T05:45:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
}, 150);

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <CopilotKitProvider credentials="include" runtimeUrl="/api/copilotkit">
          <TooltipProvider>
            <ActiveBotProvider>
              <main className="flex h-svh flex-col">
                <ChannelChat channel={CONVERSATION} runtimeAgentId="seed-bot" />
              </main>
            </ActiveBotProvider>
          </TooltipProvider>
        </CopilotKitProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
