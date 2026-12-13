import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ConversationAllowances } from "@/components/approvals/conversation-allowances";
import { ConversationView } from "@/components/channels/conversation-view";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A conversation with three actions allowed in it, as a page of its own for
 * conversation-allowances-layout.test.tsx to bundle and load in a browser: the real conversation
 * view and composer, with the lines above the composer as the conversation screen passes them. The
 * test serves the grants and counts every Turn off.
 *
 * `?theme=dark` draws it in the dark theme.
 */
setCurrentOrganization("default");

if (new URLSearchParams(location.search).get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}

const SO_FAR: Message[] = [
  {
    id: "asked",
    role: "user",
    content:
      "Tell the design channel the launch moved to Thursday, then email Priya.",
  },
  {
    id: "done",
    role: "assistant",
    content:
      "Posted in #design and sent Priya the new date. I added a thumbs-up to Sam's reply.",
  },
];

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <div className="flex h-svh flex-col bg-background text-foreground">
            <ConversationView
              channelId="channel-1"
              messages={SO_FAR}
              notice={<ConversationAllowances threadId="thread-1" />}
              onSubmit={async () => {}}
            />
          </div>
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
