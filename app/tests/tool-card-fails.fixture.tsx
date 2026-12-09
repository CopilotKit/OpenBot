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
import { TooltipProvider } from "@/components/ui/tooltip";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { SendFileTool } from "@/lib/copilot/send-file-tool";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { channelPages, PAGE_ARGS, PAGE_CALL } from "./tool-card-fails.data";

/**
 * The conversation in tool-card-fails.data.ts, for tool-card-fails-browser.test.tsx to bundle and
 * load in a real browser.
 *
 * `?break=row` makes the Slack step's row throw as it draws, `?break=line` its plain line, and
 * `?break=both` both (the test's build arranges the throw, `brokenParts`). `?live=1` draws the turn
 * still running with the step's answer still to come, and `window.answer()` then brings the answer
 * and the step after it, and stops breaking anything: a card that threw while its call ran.
 */
setCurrentOrganization("default");

const params = new URLSearchParams(location.search);
const broken = params.get("break") ?? "none";
const live = params.get("live") === "1";
const parts = globalThis as typeof globalThis & {
  __openbotBroken?: { rows: Set<string>; lines: Set<string> };
};
parts.__openbotBroken = {
  rows: new Set(broken === "row" || broken === "both" ? [PAGE_CALL] : []),
  lines: new Set(broken === "line" || broken === "both" ? [PAGE_ARGS] : []),
};

let answer: () => void = () => {};
(window as unknown as { answer: () => void }).answer = () => answer();

function Conversation() {
  const [state, setState] = useState({
    busy: live,
    messages: channelPages({ paged: !live, next: false }),
  });
  answer = () => {
    parts.__openbotBroken = { rows: new Set(), lines: new Set() };
    setState({
      busy: true,
      messages: channelPages({ paged: true, next: true }),
    });
  };
  return (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <ChatTranscript
        busy={state.busy}
        messages={state.messages as Message[]}
        restoring={false}
      />
    </div>
  );
}

const router = createRouter({
  routeTree: createRootRoute({ component: Conversation }),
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
