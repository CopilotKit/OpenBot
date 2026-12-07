import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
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
import { GroupChat } from "@/components/channels/group-chat";
import { TooltipProvider } from "@/components/ui/tooltip";
import { readableTurns, withOlderPage } from "@/lib/copilot/thread-messages";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A long conversation, for long-conversation-browser.test.tsx to bundle and load in a real browser:
 * `?total=` messages stored (1,000 by default), the newest 100 held as the conversation opens, and
 * each older page of 100 read as the transcript asks for it (`older`), after `?delay=` ms (600 by
 * default). `?fail=1` has the first older page fail. The page counts its reads on `window.olderReads`.
 */
setCurrentOrganization("default");

const search = new URLSearchParams(location.search);
const total = Number(search.get("total") ?? "1000");
const delay = Number(search.get("delay") ?? "600");
let failNext = search.get("fail") === "1";
const PAGE = 100;

/** A working conversation: questions, answers of a few lines, now and then a longer one. */
const stored = readableTurns(
  Array.from({ length: total }, (_, index) =>
    index % 2 === 0
      ? {
          id: `m${index}`,
          role: "user",
          content: `Question ${index}: what changed in the numbers this week?`,
        }
      : {
          id: `m${index}`,
          role: "assistant",
          content:
            index % 7 === 1
              ? `Answer ${index}. Here is what I found.\n\n- Revenue is up 4% on last week.\n- Two invoices are still open.\n- The forecast holds.`
              : `Answer ${index}. The numbers held steady this week.`,
        },
  ),
).messages;

declare global {
  interface Window {
    olderReads: number;
  }
}
window.olderReads = 0;

function Conversation() {
  const [held, setHeld] = useState<Message[]>(() => stored.slice(-PAGE));
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState(false);
  const more = held.length < stored.length;
  const load = () => {
    if (reading || !more) return;
    setReading(true);
    setFailed(false);
    window.olderReads += 1;
    setTimeout(() => {
      setReading(false);
      if (failNext) {
        failNext = false;
        setFailed(true);
        return;
      }
      setHeld((now) => {
        const from = Math.max(0, stored.length - now.length - PAGE);
        return withOlderPage(
          now,
          stored.slice(from, stored.length - now.length),
        );
      });
    }, delay);
  };
  return (
    <ChatTranscript
      busy={false}
      messages={held}
      restoring={false}
      {...(more ? { older: { reading, failed, load } } : {})}
    />
  );
}

/* `?screen=group`: a group conversation instead, read from the API the test plays. */
const group = search.get("screen") === "group";

const rootRoute = createRootRoute({
  component: () => (
    <div className="flex h-svh flex-col bg-background text-foreground">
      {group ? <GroupChat channelId="group-long" /> : <Conversation />}
    </div>
  ),
});
const router = createRouter({
  routeTree: rootRoute,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
