import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { conversationAtPath } from "@/lib/channels/conversation-at";
import { readableTurns, withOlderPage } from "@/lib/copilot/thread-messages";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A long conversation opened at one of its messages, for conversation-at-browser.test.tsx to bundle
 * and load in a real browser: 600 messages stored, the newest 100 held as it opens, each older page
 * of 100 read as the transcript asks for it, after 250 ms. `?at=<message id>` is the message the
 * address names (`conversationAt`), opened as the app's own link opens it. `window.addReply()` has
 * the Bot answer at the end, as a reply arriving while the person reads.
 */
setCurrentOrganization("default");

const search = new URLSearchParams(location.search);
const at = search.get("at");
const TOTAL = 600;
const PAGE = 100;
const DELAY_MS = 250;

const stored = readableTurns(
  Array.from({ length: TOTAL }, (_, index) =>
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
    addReply: () => void;
  }
}
window.olderReads = 0;
window.addReply = () => {};

function Conversation() {
  const [held, setHeld] = useState<Message[]>(() => stored.slice(-PAGE));
  const [reading, setReading] = useState(false);
  const [added, setAdded] = useState<Message[]>([]);
  useEffect(() => {
    window.addReply = () =>
      setAdded((now) => [
        ...now,
        {
          id: `new${now.length}`,
          role: "assistant",
          content: `A new answer ${now.length}. The invoices are paid.`,
        } as Message,
      ]);
  }, []);
  const more = held.length < stored.length;
  const load = () => {
    if (reading || !more) return;
    setReading(true);
    window.olderReads += 1;
    setTimeout(() => {
      setReading(false);
      setHeld((now) => {
        const from = Math.max(0, stored.length - now.length - PAGE);
        return withOlderPage(
          now,
          stored.slice(from, stored.length - now.length),
        );
      });
    }, DELAY_MS);
  };
  return (
    <ChatTranscript
      busy={false}
      conversationId="long"
      messages={[...held, ...added]}
      restoring={false}
      {...(more ? { older: { reading, failed: false, load } } : {})}
    />
  );
}

const rootRoute = createRootRoute({
  component: () => (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <Outlet />
      <Toaster />
    </div>
  ),
});
const chatRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/channel/$channelId",
  component: Conversation,
});
const router = createRouter({
  routeTree: rootRoute.addChildren([chatRoute]),
  history: createMemoryHistory({
    initialEntries: [conversationAtPath("long", at)],
  }),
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
