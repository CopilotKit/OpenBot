import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SendFileTool } from "@/lib/copilot/send-file-tool";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A conversation about a pull request, for diff-in-chat-browser.test.ts to bundle and load in a real
 * browser: the person attaches a patch and asks for a fix; the Bot shows its change as a ```diff in
 * its reply and sends the whole change as a .diff file. Drawn as a reopened conversation is, from the
 * messages the server keeps, with `send_file`'s renderer registered as the app registers it.
 *
 * `?theme=dark` draws it in the dark theme. The attachments' bytes come from the test.
 */
setCurrentOrganization("default");
if (new URLSearchParams(location.search).get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}

const SHOWN = [
  "diff --git a/src/components/pricing-table.tsx b/src/components/pricing-table.tsx",
  "--- a/src/components/pricing-table.tsx",
  "+++ b/src/components/pricing-table.tsx",
  "@@ -42,7 +42,9 @@ export function PricingTable({ plans }: PricingTableProps) {",
  "   return (",
  '     <section className="grid gap-6 md:grid-cols-3">',
  "       {plans.map((plan) => (",
  "-        <PlanCard key={plan.name} plan={plan} />",
  "+        <PlanCard",
  "+          highlighted={plan.name === recommended}",
  "+          key={plan.id}",
  "+          plan={plan}",
  "+        />",
  "       ))}",
  "     </section>",
  "   );",
].join("\n");

const REPLY = `I fixed the pricing table: each card is keyed by its plan's id, and the recommended plan is highlighted.\n\n\`\`\`diff\n${SHOWN}\n\`\`\`\n\nThe plan's type carries the flag:\n\n\`\`\`ts\nexport type Plan = { id: string; name: string; price: number; recommended?: boolean };\n\`\`\`\n\nThe whole change, with the test, is in the file below.`;

const messages: Message[] = [
  {
    id: "asked",
    role: "user",
    content: [
      {
        type: "text",
        text: "Here's the patch from PR 22. Can you fix the pricing table keys and highlight the recommended plan?",
      },
      {
        type: "document",
        source: {
          type: "url",
          value: "/api/attachments/person-patch",
          mimeType: "text/x-diff",
        },
        metadata: {
          attachmentId: "person-patch",
          filename: "pr22-pricing.patch",
          sizeBytes: 1_284,
        },
      },
    ],
  } as unknown as Message,
  { id: "reply", role: "assistant", content: REPLY },
  {
    id: "send",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "send-1",
        type: "function",
        function: {
          name: "send_file",
          arguments: JSON.stringify({ name: "pr22-codex-website.diff" }),
        },
      },
    ],
  },
  {
    id: "send-result",
    role: "tool",
    toolCallId: "send-1",
    content: JSON.stringify({
      ok: true,
      file: {
        attachmentId: "bot-diff",
        name: "pr22-codex-website.diff",
        mimeType: "text/x-diff",
        sizeBytes: 2_150,
        url: "/api/attachments/bot-diff",
      },
    }),
  },
];

const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <SendFileTool />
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
