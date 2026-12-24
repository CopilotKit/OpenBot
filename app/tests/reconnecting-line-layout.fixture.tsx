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
import { Observable, ReplaySubject } from "rxjs";
import { ConversationView } from "@/components/channels/conversation-view";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useReconnecting } from "@/lib/copilot/reconnecting";
import { TURN_STOPPED, type TurnEnding } from "@/lib/copilot/stopped-turn";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A conversation whose Bot's model connection drops, as a page of its own for
 * reconnecting-line-layout.test.tsx to bundle and load in a browser: the real conversation view and
 * transcript, and a real AG-UI agent read by `useReconnecting`, as the conversation screen reads it.
 * The test says what the run sends next with `window.__say(step)`.
 *
 * `?theme=dark` draws it in the dark theme.
 */
type Step =
  | "dropped"
  | "outage"
  | "limited"
  | "limited-tomorrow"
  | "back"
  | "words"
  | "more"
  | "step"
  | "finished"
  | "resumes";
type Page = Window & { __say: (step: Step) => void };
/** The plan's usage limit, in the provider's words. */
const LIMITED = "You've hit your usage limit. It resets soon.";
/** Says how the turn ended, as the conversation screen does: set by the conversation below. */
let showEnding: (ending: TurnEnding | null) => void = () => {};
const page = window as unknown as Page;
setCurrentOrganization("default");

if (new URLSearchParams(location.search).get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}

class DroppingBot extends AbstractAgent {
  private said = new ReplaySubject<BaseEvent>();
  private ids = { threadId: "thread-1", runId: "run-1" };
  constructor() {
    super({
      agentId: "bot",
      threadId: "thread-1",
      initialMessages: [
        {
          id: "asked",
          role: "user",
          content: "Summarize this quarter's numbers for the board.",
        },
      ],
    });
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    this.ids = { threadId: input.threadId, runId: input.runId };
    this.say({ type: EventType.RUN_STARTED, ...this.ids });
    return new Observable<BaseEvent>((subscriber) => {
      const hearing = this.said.subscribe(subscriber);
      return () => hearing.unsubscribe();
    });
  }
  say(event: Record<string, unknown>) {
    this.said.next(event as unknown as BaseEvent);
  }
  step(step: Step) {
    if (step === "dropped")
      this.say({
        type: EventType.CUSTOM,
        name: "openbot.reconnecting",
        value: { attempt: 2, attempts: 10, retryInMs: 8000 },
      });
    // A wait bounded by time, as any Bot may send one: minutes for an outage, and a usage limit's reset.
    if (step === "outage")
      this.say({
        type: EventType.CUSTOM,
        name: "openbot.reconnecting",
        value: { reason: "provider_down", retryInMs: 252_000 },
      });
    if (step === "limited")
      this.say({
        type: EventType.CUSTOM,
        name: "openbot.reconnecting",
        value: { reason: "usage_limit", retryInMs: 165 * 60_000 },
      });
    if (step === "limited-tomorrow")
      this.say({
        type: EventType.CUSTOM,
        name: "openbot.reconnecting",
        value: { reason: "usage_limit", retryInMs: 23 * 60 * 60_000 },
      });
    if (step === "back")
      this.say({
        type: EventType.CUSTOM,
        name: "openbot.reconnected",
        value: {},
      });
    if (step === "words" || step === "more") {
      const messageId = `said-${step}`;
      this.say({
        type: EventType.TEXT_MESSAGE_START,
        messageId,
        role: "assistant",
      });
      this.say({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId,
        delta:
          step === "words"
            ? "Revenue grew 12% on last quarter, led by the two new enterprise contracts."
            : "Costs held flat.",
      });
      this.say({ type: EventType.TEXT_MESSAGE_END, messageId });
    }
    // A step the Bot took and its answer, as a run sends one: the turn folds into its work line.
    if (step === "step") {
      const toolCallId = "listed";
      this.say({
        type: EventType.TOOL_CALL_START,
        toolCallId,
        toolCallName: "list_files",
        parentMessageId: "listing",
      });
      this.say({ type: EventType.TOOL_CALL_ARGS, toolCallId, delta: "{}" });
      this.say({ type: EventType.TOOL_CALL_END, toolCallId });
      this.say({
        type: EventType.TOOL_CALL_RESULT,
        messageId: "listed-answer",
        toolCallId,
        content: "3 files",
        role: "tool",
      });
    }
    if (step === "finished") {
      this.say({ type: EventType.RUN_FINISHED, ...this.ids });
      this.said.complete();
    }
    /*
     * The plan's usage limit, which says when it resets: the run ends on it, and the turn goes on by
     * itself at the reset (`TurnEnding.resumesAt`, as the conversation screen reads it from the
     * RUN_ERROR's `metadata.resumesAt`).
     */
    if (step === "resumes") {
      this.say({ type: EventType.RUN_ERROR, message: LIMITED });
      this.said.complete();
      showEnding({
        message: LIMITED,
        ending: "failed",
        resumesAt: Date.now() + 165 * 60_000,
      });
    }
  }
}

const bot = new DroppingBot();
page.__say = (step) => bot.step(step);

const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});

function Conversation() {
  const reconnecting = useReconnecting(bot);
  const [messages, setMessages] = useState<Message[]>(() => [...bot.messages]);
  const [busy, setBusy] = useState(false);
  const [ending, setEnding] = useState<TurnEnding | null>(null);
  showEnding = setEnding;
  useEffect(() => {
    const subscription = bot.subscribe({
      onRunInitialized: () => setBusy(true),
      onRunFinalized: () => setBusy(false),
      onMessagesChanged: ({ messages: now }) => setMessages([...now]),
    });
    void bot.runAgent().catch(() => undefined);
    return () => subscription.unsubscribe();
  }, []);
  return (
    <ConversationView
      busy={busy}
      channelId="channel-1"
      messages={messages}
      onSubmit={async () => {}}
      pending={busy}
      reconnecting={reconnecting}
      stoppable={busy}
      {...(ending ? { stopped: ending } : {})}
      onStopResume={() =>
        setEnding({ message: TURN_STOPPED, ending: "stopped" })
      }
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
