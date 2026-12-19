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
import { readableTurns } from "@/lib/copilot/thread-messages";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { type Failure, retriedTurn } from "./retried-card.data";

/**
 * The settings call a Bot got wrong and then made again, for retried-card-browser.test.tsx to bundle
 * and load in a real browser, read the way a reload reads it. `?failure=` is how the failure reached
 * the chat (`server`, `harness`, `claude-code`); `?retried=0` is the Bot stopping at its mistake.
 */
setCurrentOrganization("default");

const search = new URLSearchParams(location.search);
const { messages } = readableTurns(
  retriedTurn({
    failure: (search.get("failure") ?? "server") as Failure,
    retried: search.get("retried") !== "0",
  }),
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
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
