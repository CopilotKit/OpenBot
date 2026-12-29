// First, as `main.tsx` has it: Trusted Types' policies.
import "@/lib/trusted-types";
import type { Message } from "@ag-ui/core";
import {
  CopilotChatConfigurationProvider,
  CopilotKitProvider,
} from "@copilotkit/react-core/v2";
import { NOT_SHOWN, NOT_SHOWN_TAIL } from "@openbot/shared/component-markers";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { publishedPlaygroundQueryOptions } from "@/lib/components/queries";
import { ActiveBotProvider, useActiveBot } from "@/lib/copilot/active-bot";
import { SandboxedFrame } from "@/lib/copilot/sandboxed-frame";
import { SandboxedTools } from "@/lib/copilot/sandboxed-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import {
  BOT,
  INVOICE,
  INVOICE_ARGS,
  PAYROLL,
  PLAYGROUND_SAMPLE,
} from "./playground-component-in-chat.data";

/**
 * A conversation with a Bot that drew components an admin published in the Playground, for
 * playground-component-in-chat.test.tsx to load in a browser.
 *
 * The app's own pieces: `SandboxedTools` registered as the provider registers it, the Bot declared
 * the way a conversation declares it (`useActiveBot`), and the real transcript drawing the calls
 * the turn left. The app opened on a page with no conversation, so the published components arrive
 * before any Bot is declared, and the Bot's grants after that: the order a person sees when they
 * open the conversation from Home.
 *
 * `?playground` draws the invoice card as the Playground's Preview draws it instead, for the
 * screenshots to be compared side by side.
 */
setCurrentOrganization("default");

function call(
  id: string,
  ask: string,
  name: string,
  args: Record<string, unknown>,
  result: string,
): Message[] {
  return [
    { id: `${id}-ask`, role: "user", content: ask },
    {
      id: `${id}-call`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    },
    { id: `${id}-result`, role: "tool", toolCallId: id, content: result },
  ];
}

const MESSAGES: Message[] = [
  // Granted to the Bot, allowed when it was called: drawn.
  ...call(
    "call-invoice",
    "Show me an invoice card titled Invoice 1043 with the body: 2 hours of design review, due Monday.",
    INVOICE.name,
    INVOICE_ARGS,
    "It is now on screen for the person.",
  ),
  // Published, but the Bot is held back from it: refused, whatever its call's result says.
  ...call(
    "call-payroll",
    "And the payroll summary for November.",
    PAYROLL.name,
    { title: "November payroll", body: "42 people, paid on the 28th." },
    "It is now on screen for the person.",
  ),
  // Refused when it was called, and read again after a reload: still the refusal.
  ...call(
    "call-invoice-refused",
    "Show Invoice 1044 too.",
    INVOICE.name,
    { title: "Invoice 1044", body: "Copy edits." },
    `${NOT_SHOWN}${INVOICE.title}. That component was switched off for this Bot.${NOT_SHOWN_TAIL}`,
  ),
];

/** The conversation, opened once the published components are on hand. */
function Conversation() {
  const published = useQuery(publishedPlaygroundQueryOptions());
  if (!published.data) return null;
  return <BotConversation />;
}

function BotConversation() {
  useActiveBot(BOT);
  return <ChatTranscript busy={false} messages={MESSAGES} restoring={false} />;
}

/** The invoice card in the Playground's Preview box, drawn from its sample arguments. */
function PlaygroundPreview() {
  return (
    <div className="p-6">
      <div className="rounded-lg border p-4">
        <div className="mb-2 font-medium text-sm">Preview</div>
        <SandboxedFrame
          content={{
            css: INVOICE.source.css,
            cssComplete: true,
            html: [INVOICE.source.html],
            htmlComplete: true,
            jsFunctions: `window.__args = ${JSON.stringify(PLAYGROUND_SAMPLE)};\n${INVOICE.source.jsFunctions}`,
            jsFunctionsComplete: true,
            generating: false,
          }}
        />
      </div>
    </div>
  );
}

const playground = new URLSearchParams(location.search).has("playground");

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <ActiveBotProvider>
          <SandboxedTools />
          <CopilotChatConfigurationProvider agentId={BOT} threadId="thread-1">
            <TooltipProvider>
              <div
                className="bg-background text-foreground"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  height: "100vh",
                }}
              >
                {playground ? <PlaygroundPreview /> : <Conversation />}
              </div>
            </TooltipProvider>
          </CopilotChatConfigurationProvider>
        </ActiveBotProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
