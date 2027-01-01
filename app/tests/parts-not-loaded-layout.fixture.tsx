import type { Message } from "@ag-ui/core";
import {
  AbstractAgent,
  type BaseEvent,
  CopilotKitProvider,
  EventType,
  type RunAgentInput,
} from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Observable } from "rxjs";
import { ConversationView } from "@/components/channels/conversation-view";
import { TooltipProvider } from "@/components/ui/tooltip";
import { usePartsNotLoaded } from "@/lib/copilot/parts-not-loaded";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A conversation whose Bot answered without parts that didn't load as its run started, as a page of
 * its own for parts-not-loaded-layout.test.tsx to bundle and load in a browser: the real conversation
 * view and transcript, and a real AG-UI agent read by `usePartsNotLoaded`, as the conversation screen
 * reads it. The run is sent whole, as a reload's replay sends it.
 *
 * `?theme=dark` draws it in the dark theme. `?case=one` draws a single part that took too long, with
 * one screen to open; `skills` one that failed, `named` a connector that didn't answer; the default
 * is three parts, two of them with a screen.
 */
setCurrentOrganization("default");
const search = new URLSearchParams(location.search);
if (search.get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}
const CASES: Record<string, { part: string; reason: string; name?: string }[]> =
  {
    one: [{ part: "memory", reason: "slow" }],
    skills: [{ part: "skills", reason: "failed" }],
    named: [{ part: "apps", reason: "failed", name: "Notion" }],
  };
const PARTS = CASES[search.get("case") ?? ""] ?? [
  { part: "apps", reason: "failed" },
  { part: "skills", reason: "slow" },
  { part: "tools", reason: "failed" },
];

class AnsweredWithoutBot extends AbstractAgent {
  constructor() {
    super({
      agentId: "bot",
      threadId: "thread-1",
      initialMessages: [
        {
          id: "asked",
          role: "user",
          content:
            "What's on my calendar this week, and anything I should prepare for?",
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
        name: "openbot.parts-not-loaded",
        value: { parts: PARTS },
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
          "Here is what I can tell without your calendar: you mentioned a board review on Thursday, so the deck and last quarter's numbers are worth a look.",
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

const bot = new AnsweredWithoutBot();
const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});

function Conversation() {
  const partsNotLoaded = usePartsNotLoaded(bot);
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
      onSubmit={async () => {}}
      partsNotLoaded={partsNotLoaded}
      pending={false}
      stoppable={false}
    />
  );
}

const router = createRouter({
  routeTree: createRootRoute({
    component: () => (
      <div className="flex h-svh flex-col bg-background text-foreground">
        <Conversation />
      </div>
    ),
  }),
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
