import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BotPauses,
  useAnchoredPauses,
} from "@/components/approvals/inline-approval";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { ComposerColumn } from "@/components/channels/conversation-columns";
import { anchoredIn } from "@/components/channels/pause-anchors";
import { NeedsYouPanel } from "@/components/chief-of-staff/needs-you-panel";
import { BotNeedsYou } from "@/components/needs-you/board";
import { setNeedsYouOpen } from "@/lib/needs-you-panel";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

// The organization the fake server answers for, as every test starts in (tests/preload.ts).
setCurrentOrganization("default");

/**
 * A conversation where a connected Bot paused its run to ask the person, as a page of its own for
 * bot-pause-browser.test.tsx to bundle and load in a real browser. The transcript the app draws from
 * the conversation as the server has it now (`/conversation.json`), with the Bot's pauses where the
 * conversation page draws them: one about a tool call at that call, the others under the last turn
 * (`BotPauses`, as ChannelChat mounts it). `/needs-you` is the Bot's Needs you board, and
 * `/channel/<id>` the conversation again, where the board's Answer leads.
 */

const THREAD = "thread-1";

function Conversation() {
  const [messages, setMessages] = useState<Message[] | null>(null);
  useEffect(() => {
    void fetch("/conversation.json")
      .then((answer) => answer.json())
      .then((loaded: Message[]) => setMessages(loaded));
  }, []);
  // Read as ChannelChat reads them, and handed to the transcript the same way.
  const pauses = useAnchoredPauses(THREAD);
  return (
    // As the conversation page lays it out (`ConversationView`): the transcript scrolls in the
    // window's height in its own column, and what waits at the end sits under it in the message
    // box's column (`ComposerColumn`), as ChannelChat's notice does.
    <section aria-label="Conversation" className="flex h-dvh w-full flex-col">
      <div className="flex min-h-0 flex-1 flex-col">
        {messages ? (
          <ChatTranscript
            busy={false}
            messages={messages}
            pauses={pauses}
            restoring={false}
            threadId={THREAD}
          />
        ) : null}
      </div>
      <ComposerColumn>
        <BotPauses anchored={anchoredIn(messages ?? [])} threadId={THREAD} />
      </ComposerColumn>
    </section>
  );
}

function Shell() {
  return (
    <main className="min-h-screen bg-background text-foreground">
      <QueryClientProvider client={queryClient}>
        <CopilotKitProvider runtimeUrl="/api/copilotkit">
          <ComputerTools />
          <Outlet />
        </CopilotKitProvider>
      </QueryClientProvider>
    </main>
  );
}

function NeedsYouSheet() {
  useEffect(() => setNeedsYouOpen(true), []);
  return <NeedsYouPanel />;
}

const root = createRootRoute({ component: Shell });
const router = createRouter({
  routeTree: root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: "/",
      component: Conversation,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/channel/$channelId",
      component: Conversation,
    }),
    createRoute({
      getParentRoute: () => root,
      // The Needs you sheet over Conversations, open, as its row at the top of the list opens it.
      path: "/needs-you-sheet",
      component: NeedsYouSheet,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/needs-you",
      component: () => (
        <div className="mx-auto w-full max-w-3xl p-4">
          <BotNeedsYou agentId="finance-agent" />
        </div>
      ),
    }),
  ]),
});

const element = document.getElementById("root");
if (element) createRoot(element).render(<RouterProvider router={router} />);
