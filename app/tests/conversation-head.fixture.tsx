import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import {
  HeaderCallButton,
  HeaderCallPanel,
} from "@/components/channels/header-call";
import { createCallSlot } from "@/components/channels/voice-call-slot";
import { ConversationOptions } from "@/components/main-chat/conversation-options";
import { PlanHeadingButtons } from "@/components/planning/plan-heading";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import { UndoProvider } from "@/components/redesign-shell/subthread-list/undo-toast";
import type { AgentChannel, ChannelSummary } from "@/lib/channels/queries";
import { channelKeys } from "@/lib/channels/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { VoiceSession } from "@/lib/voice/session";
import { queryClient } from "@/query-client";

/**
 * A conversation's head in the new design, with the app's own Call, live call and options, on one
 * page for conversation-head-browser.test.ts to bundle and load in a real browser. `?scene=` picks
 * a main chat, a subthread, or a call connecting in a main chat.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });

const scene = new URLSearchParams(location.search).get("scene") ?? "main";
const BOT = { id: "growth", name: "Growth Analyst" };

const channel = {
  id: scene === "sub" ? "sub-1" : "main-growth",
  name: BOT.name,
  agentIds: [BOT.id],
  threadId: "thread",
  active: true,
  lastMessageAt: null,
  ...(scene === "sub"
    ? { originConversationId: "main-growth" }
    : { main: true }),
} as AgentChannel;

queryClient.setQueryData(
  deploymentKeys.redesign(currentOrganizationId()),
  true,
);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: true,
  edition: "team",
  mainConversations: true,
  conversationBotChange: true,
  voice: true,
} satisfies DeploymentCapabilities);
queryClient.setQueryData(channelKeys.byBot(BOT.id), {
  pages: [
    {
      channels: [
        {
          ...channel,
          summary: "Trial conversion by cohort",
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-12-01T00:00:00.000Z",
          pinned: true,
          lastReadAt: null,
          canRename: true,
        } as ChannelSummary,
      ],
      nextCursor: null,
    },
  ],
  pageParams: [""],
});

const slot = createCallSlot();
const session = new VoiceSession({
  channelId: channel.id,
  connect: () => new Promise(() => {}),
  askAgent: async () => "",
  context: () => "",
});
slot.publish({
  session,
  supported: true,
  open: () => void session.start(),
  name: BOT.name,
  seed: BOT.id,
  finish: null,
  taskRunning: false,
});
if (scene === "call") void session.start();

function Head() {
  return (
    <ShellProvider>
      <SidePanelProvider>
        <UndoProvider>
          <main className="min-h-screen bg-background text-foreground">
            <div
              className="@container/conversation-header sticky top-0 flex min-h-12 flex-row items-center justify-between gap-2 px-3 py-2 md:min-h-14 md:px-5"
              data-slot="conversation-header"
            >
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="truncate font-medium text-sm">
                  {scene === "sub"
                    ? "Trial conversion by cohort"
                    : `Chat with ${BOT.name}`}
                </span>
              </div>
              <div className="conversation-head-tools flex shrink-0 flex-row items-center gap-1.5">
                <PlanHeadingButtons bot={BOT} chat={channel.id} />
                <HeaderCallButton slot={slot} />
                <HeaderCallPanel slot={slot} />
                <ConversationOptions
                  bot={BOT}
                  callSlot={slot}
                  channel={channel}
                />
              </div>
            </div>
          </main>
          <SidePanelHost />
        </UndoProvider>
      </SidePanelProvider>
    </ShellProvider>
  );
}

const router = createRouter({
  routeTree: createRootRoute({ component: Head }),
  history: createBrowserHistory(),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
