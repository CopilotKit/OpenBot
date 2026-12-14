import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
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
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { readableTurns } from "@/lib/copilot/thread-messages";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { HELD_TURN_DONE, heldTurn } from "./held-for-check.data";

/**
 * A turn whose draft was held once for the check against what the Bot read, for
 * held-for-check-browser.test.tsx to bundle and load in a real browser, read the way a reload reads it.
 */
setCurrentOrganization("default");

const { messages } = readableTurns(heldTurn());
export const DONE = HELD_TURN_DONE;

const rootRoute = createRootRoute({
  component: () => (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <ChatTranscript
        busy={false}
        messages={messages as Message[]}
        restoring={false}
      />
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
        <ComputerTools />
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
