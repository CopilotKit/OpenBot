import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { SEND_FILE_CONTENTS_TOOL } from "@openbot/shared/send-file";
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
import { SendFileTool } from "@/lib/copilot/send-file-tool";
import { readableTurns } from "@/lib/copilot/thread-messages";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { kiteTurn } from "./failed-send-folds.data";

/**
 * The conversation that found it, for failed-send-browser.test.tsx to bundle and load in a real
 * browser: a Bot that sent a picture twice before it was a file, then sent it. Read the way a reload
 * reads it. `?tool=send_file` has the Bot send by the file's contents instead of from its computer.
 */
setCurrentOrganization("default");

const tool = new URLSearchParams(location.search).get("tool");
const { messages } = readableTurns(
  kiteTurn(tool === SEND_FILE_CONTENTS_TOOL ? { tool } : {}),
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
        <SendFileTool />
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
