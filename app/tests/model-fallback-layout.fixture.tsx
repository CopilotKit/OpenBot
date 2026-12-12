import type { Message } from "@ag-ui/core";
import {
  AbstractAgent,
  type BaseEvent,
  CopilotKitProvider,
  EventType,
  type RunAgentInput,
} from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Observable } from "rxjs";
import { ConversationView } from "@/components/channels/conversation-view";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useModelFallbacks } from "@/lib/copilot/model-fallback";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A conversation whose model declined a turn and another model answered it, as a page of its own for
 * model-fallback-layout.test.tsx to bundle and load in a browser: the real conversation view and
 * transcript, and a real AG-UI agent read by `useModelFallbacks`, as the conversation screen reads
 * it. The run is sent whole, as a reload's replay sends it.
 *
 * `?theme=dark` draws it in the dark theme. `?case=retired` draws a run on a model its provider
 * retired, moved to the named successor for the rest of the conversation, as the server sends it.
 */
setCurrentOrganization("default");
const search = new URLSearchParams(location.search);
if (search.get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}
const SWITCH =
  search.get("case") === "retired"
    ? {
        from: "gpt-5-mini",
        to: "gpt-6.1-terra",
        category: "retired",
        forConversation: true,
      }
    : { from: "claude-opus-5-5", to: "claude-opus-4-8", category: "cyber" };

class SwitchedBot extends AbstractAgent {
  constructor() {
    super({
      agentId: "bot",
      threadId: "thread-1",
      initialMessages: [
        {
          id: "asked",
          role: "user",
          content:
            "Write a script that checks which ports on our staging server are open.",
        },
      ],
    });
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    const ids = { threadId: input.threadId, runId: input.runId };
    const events = [
      { type: EventType.RUN_STARTED, ...ids },
      {
        type: EventType.CUSTOM,
        name: "openbot.model-fallback",
        value: SWITCH,
      },
      {
        type: EventType.TEXT_MESSAGE_START,
        messageId: "answer",
        role: "assistant",
      },
      {
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "answer",
        delta:
          "Here is a short script that checks the ports your staging server listens on, using `nc` with a one second timeout for each port.",
      },
      { type: EventType.TEXT_MESSAGE_END, messageId: "answer" },
      { type: EventType.RUN_FINISHED, ...ids },
    ] as unknown as BaseEvent[];
    return new Observable<BaseEvent>((subscriber) => {
      for (const event of events) subscriber.next(event);
      subscriber.complete();
    });
  }
}

const bot = new SwitchedBot();
const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});

function Conversation() {
  const modelFallbacks = useModelFallbacks(bot);
  const [messages, setMessages] = useState<Message[]>(() => [...bot.messages]);
  useEffect(() => {
    const subscription = bot.subscribe({
      onMessagesChanged: ({ messages: now }) => setMessages([...now]),
    });
    void bot.runAgent().catch(() => undefined);
    return () => subscription.unsubscribe();
  }, []);
  return (
    <ConversationView
      busy={false}
      channelId="channel-1"
      messages={messages}
      modelFallbacks={modelFallbacks}
      onSubmit={async () => {}}
      pending={false}
      stoppable={false}
    />
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <div className="flex h-svh flex-col bg-background text-foreground">
            <Conversation />
          </div>
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
