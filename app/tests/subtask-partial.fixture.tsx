import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { SUBAGENT_TOOL } from "@openbot/shared/subagent";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";

/**
 * A finished turn where the Bot gave two parts to subtasks, for subtask-partial-browser.test.ts to
 * bundle and load in a real browser: one subtask OpenBot stopped at its limit (its result marked
 * `partial`), one that finished. Drawn as a reopened conversation is, from the messages the server
 * keeps. `?theme=dark` draws it in the dark theme.
 */
setCurrentOrganization("default");
if (new URLSearchParams(location.search).get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}

const PARTIAL_THREAD = "0193c2a1-5b7e-8f00-9a11-2b3c4d5e6f70";
const FINISHED_THREAD = "0193c2a1-5b7e-8f00-9a11-2b3c4d5e6f71";

const messages: Message[] = [
  {
    id: "asked",
    role: "user",
    content:
      "Review every closed-lost deal from June to November and tell me why we lost each one.",
  },
  {
    id: "split",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "part-1",
        type: "function",
        function: {
          name: SUBAGENT_TOOL,
          arguments: JSON.stringify({
            task: "Closed-lost deals June to August: read each deal's loss reason, notes and the last emails, and say why it was lost.",
            answer: "A table: deal, amount, close date, why it was lost.",
            apps: ["HubSpot", "Gmail"],
          }),
        },
      },
      {
        id: "part-2",
        type: "function",
        function: {
          name: SUBAGENT_TOOL,
          arguments: JSON.stringify({
            task: "Closed-lost deals September to November: read each deal's loss reason, notes and the last emails, and say why it was lost.",
            answer: "A table: deal, amount, close date, why it was lost.",
            apps: ["HubSpot", "Gmail"],
          }),
        },
      },
    ],
  },
  {
    id: "part-1-result",
    role: "tool",
    toolCallId: "part-1",
    content: JSON.stringify({
      answer:
        "| Deal | Amount | Closed | Why |\n| --- | --- | --- | --- |\n| Northwind Traders | $100,000 | Aug 4 | No response after the proposal |\n| Fabrikam | $100,000 | Jul 20 | Chose to build in-house |\n\nNot read: Tailspin Toys (Jun 25), Wingtip Supply (Aug 18).",
      threadId: PARTIAL_THREAD,
      steps: 50,
      partial: true,
      limit: "tool_calls",
      modelSteps: 12,
      next: "This answer is partial.",
    }),
  },
  {
    id: "part-2-result",
    role: "tool",
    toolCallId: "part-2",
    content: JSON.stringify({
      answer:
        "| Deal | Amount | Closed | Why |\n| --- | --- | --- | --- |\n| Contoso | $60,000 | Oct 20 | Price |",
      threadId: FINISHED_THREAD,
      steps: 6,
    }),
  },
  {
    id: "reply",
    role: "assistant",
    content:
      "Three of the five deals lost from June to November came down to timing and build-versus-buy; one was price. Two June to August deals weren't read in time: Tailspin Toys and Wingtip Supply.",
  },
];

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <div className="flex h-svh flex-col bg-background text-foreground">
            <ChatTranscript
              busy={false}
              messages={messages}
              restoring={false}
            />
          </div>
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
