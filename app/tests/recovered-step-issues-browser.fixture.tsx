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
import {
  followUpTurn,
  missingFileTurn,
  outreachTurn,
} from "./recovered-step-issues.data";

/**
 * The staging turns that found it, for recovered-step-issues-browser.test.tsx to bundle and load in
 * a real browser, read the way a reload reads them. `?turn=email` is the Gmail lookup the Bot got
 * past, `?turn=stopped` the same lookup with the Bot stopping there, `?turn=drafts` the read made
 * good by the Google Doc, `?turn=missing` the file read before it was saved.
 */
setCurrentOrganization("default");

const turn = new URLSearchParams(location.search).get("turn");
const { messages } = readableTurns(
  turn === "drafts"
    ? outreachTurn()
    : turn === "missing"
      ? missingFileTurn()
      : followUpTurn({ gotPast: turn !== "stopped" }),
);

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
