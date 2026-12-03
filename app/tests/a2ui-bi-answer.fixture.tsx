import type { Message } from "@ag-ui/core";
import {
  CopilotChatConfigurationProvider,
  CopilotKitProvider,
} from "@copilotkit/react-core/v2";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { transcriptColumn } from "@/components/channels/conversation-columns";
import { BarChartCard } from "@/components/gallery/charts";
import { TooltipProvider } from "@/components/ui/tooltip";
import { generativeUiProviderOptions, OPENBOT_UI } from "@/lib/copilot/a2ui";
import { readableTurns } from "@/lib/copilot/thread-messages";
import {
  BOOKINGS,
  conversation,
  REGION_CHART_TITLE,
} from "./a2ui-bi-answer.data";

/**
 * A Business Intelligence Bot's answer in a conversation, as a page of its own for
 * a2ui-bi-answer.test.tsx to bundle and load in Chromium. The interface arrives the way the runtime
 * delivers it, as a `generative-ui-surface` activity, so CopilotKit's own renderer draws it.
 *
 * - `?only=answer` (the default): the question, the answer and its sentences.
 * - `?only=follow-up`: then a follow-up that redraws the same surface by month.
 * - `?only=live`: the answer, and `window.followUp()` moves the conversation on to the follow-up as
 *   a run's events do: the surface's activity gets the new operations, and the new turns follow.
 * - `?only=gallery`: OpenBot's own bar chart, from the gallery, with the same figures, to compare.
 * - `?replay`: the conversation is written out as the store holds it and read back through the
 *   history reader, as a conversation opened again is.
 * - `?theme=dark`: the dark scheme.
 *
 * What the renderer refused or failed to draw is kept in `window.generativeUiErrors`.
 */
const THREAD = "thread-a2ui-bi-answer";

declare global {
  interface Window {
    generativeUiErrors: string[];
    historyUnreadable: number;
    followUp?: () => void;
  }
}

const params = new URLSearchParams(location.search);
const only = params.get("only") ?? "answer";
document.documentElement.classList.toggle(
  "dark",
  params.get("theme") === "dark",
);
window.generativeUiErrors = [];
window.historyUnreadable = 0;

/** As the thread's store hands it back: written out, read in, and through the history reader. */
function replayed(messages: Message[]): Message[] {
  const stored: unknown[] = JSON.parse(JSON.stringify(messages));
  const read = readableTurns(stored);
  window.historyUnreadable = read.unreadable;
  return read.messages;
}

function opening(): Message[] {
  const stage = only === "follow-up" ? "follow-up" : "answer";
  const messages = conversation(stage, OPENBOT_UI.id);
  return params.has("replay") ? replayed(messages) : messages;
}

function Conversation() {
  const [messages, setMessages] = useState(opening);
  if (only === "live")
    window.followUp = () => {
      // A new array, with the surface's activity a new object, as the agent hands them on.
      setMessages(conversation("follow-up", OPENBOT_UI.id));
    };
  return <ChatTranscript messages={messages} restoring={false} />;
}

/** The gallery's bar chart, as OpenBot draws one of its own, at the transcript's width. */
function GalleryChart() {
  return (
    <div className={`${transcriptColumn} py-6`}>
      <BarChartCard
        title={REGION_CHART_TITLE}
        caption={`${BOOKINGS.quarter}, closed-won ACV`}
        points={BOOKINGS.byRegion.map((row) => ({
          label: row.region,
          value: row.q3,
        }))}
        basis="read"
        sources={[{ title: BOOKINGS.source }]}
        asOf={BOOKINGS.quarter}
      />
    </div>
  );
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

const { generativeUI } = generativeUiProviderOptions(true);

const root = document.getElementById("root");
if (root && generativeUI) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider
        runtimeUrl="/api/copilotkit"
        generativeUI={{
          ...generativeUI,
          errorBoundary: {
            onError: (info) => {
              window.generativeUiErrors.push(
                `${info.kind} ${info.surfaceId}${info.componentId ? `/${info.componentId}` : ""}: ${info.error?.message}`,
              );
            },
          },
        }}
      >
        <CopilotChatConfigurationProvider agentId="default" threadId={THREAD}>
          <TooltipProvider>
            <div
              className="bg-background text-foreground"
              style={{
                display: "flex",
                flexDirection: "column",
                height: "100vh",
              }}
            >
              {only === "gallery" ? <GalleryChart /> : <Conversation />}
            </div>
          </TooltipProvider>
        </CopilotChatConfigurationProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
