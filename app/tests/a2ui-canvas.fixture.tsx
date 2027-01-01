import type { Message } from "@ag-ui/core";
import {
  AbstractAgent,
  type BaseEvent,
  CopilotChatConfigurationProvider,
  CopilotKitProvider,
  EventType,
  type RunAgentInput,
  useCopilotKit,
} from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Observable } from "rxjs";
import {
  CanvasButton,
  CanvasContext,
  CanvasHost,
  CanvasTitle,
} from "@/components/channels/canvas";
import { CanvasPanel } from "@/components/channels/canvas-panel";
import { ConversationView } from "@/components/channels/conversation-view";
import { ComputerChatControls } from "@/components/computer/computer-controls";
import { IconSettings } from "@/components/icons";
import { DetailPanel } from "@/components/layout/detail-panel";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { generativeUiProviderOptions } from "@/lib/copilot/a2ui";
import { SurfaceLifecycle } from "@/lib/copilot/surface-lifecycle";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A conversation with its canvas, as a page of its own for a2ui-canvas.test.tsx to bundle and load in
 * a real browser: the real conversation view and transcript, the real detail panel the conversation
 * screen opens beside it, and the canvas in it, under CopilotKit's provider with OpenBot's catalog.
 *
 * THE BOT IS A STOCK AG-UI AGENT THAT KNOWS NOTHING ABOUT OPENBOT. Each run it plays the next turn
 * the test gave it (`window.__turns`), as AG-UI events and nothing else: the `render_ui` call and the
 * `generative-ui-surface` activity the runtime streams for it, or the activity alone, as a stock
 * agent that writes its own surfaces sends it. A `{ "gate": true }` entry holds the turn there until
 * the test calls `window.__go()`, so a surface can be looked at half drawn. Every run's input is kept
 * in `window.__inputs`, to read what the agent was offered. A `{ "together": [...] }` entry hands its
 * events over in one go, with no frame between them, as one read of a real stream does.
 *
 * `window.__ask(text)` sends the person's message and runs the Bot through CopilotKit, as the
 * conversation screen does. `window.__messages()` is the conversation as the agent holds it; a page
 * opened with `window.__seed` set (an init script) starts from those messages, as a reloaded
 * conversation starts from its stored history. `window.__older(messages)` puts an older page in front
 * of what the agent holds, as the screen does when the person scrolls back to the top.
 *
 * `?theme=dark` draws it in the dark theme.
 *
 * TWO WAYS THE SCREEN COUNTS A RUN LIVE LATER THAN THE RUN STARTS, as a real screen can:
 *
 * - `?lag=<ms>`: the screen's own state says the Bot is working, and that it stopped, this long after
 *   it did. A busy screen renders late, and a stock agent's first surface comes 15ms into its run.
 * - `?carried`: the screen holds the conversation as history being replayed, nothing live, until
 *   `window.__carry()`, as a join does until it finds the Bot still answering in it. Its asks count
 *   as sent elsewhere.
 *
 * `?pending`: a run of the Bot is going from the moment the page opens, and never ends, not sent from
 * the page: as a question the Bot asked still waits, or a turn left running on an earlier visit, a
 * routine's or another person's goes on.
 */
type Entry =
  | Record<string, unknown>
  | { gate: true }
  | { together: Record<string, unknown>[] };
type Page = Window & {
  __turns: Entry[][];
  __inputs: RunAgentInput[];
  __go: () => void;
  __ask: (text: string) => Promise<void>;
  __messages: () => Message[];
  __seed?: Message[];
  __running: () => boolean;
  __carry: () => void;
  __older: (messages: Message[]) => void;
};
const page = window as unknown as Page;
setCurrentOrganization("default");
page.__turns = [];
page.__inputs = [];

const THREAD = "thread-canvas";
const query = new URLSearchParams(location.search);
const LAG = Number(query.get("lag") ?? 0);
const PENDING = query.has("pending");

if (query.get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}

let release: (() => void) | undefined;
page.__go = () => release?.();

class StockBot extends AbstractAgent {
  run(input: RunAgentInput): Observable<BaseEvent> {
    page.__inputs.push(input);
    const turn = page.__turns.shift() ?? [];
    const ids = { threadId: input.threadId, runId: input.runId };
    return new Observable<BaseEvent>((subscriber) => {
      let stopped = false;
      void (async () => {
        subscriber.next({ type: EventType.RUN_STARTED, ...ids } as BaseEvent);
        for (const entry of turn) {
          if (stopped) return;
          if ("gate" in entry) {
            await new Promise<void>((resolve) => {
              release = resolve;
            });
            continue;
          }
          if ("together" in entry && Array.isArray(entry.together)) {
            // One read of the stream hands over every event in it at once, with no frame between.
            await new Promise((resolve) => setTimeout(resolve, 15));
            for (const event of entry.together as Record<string, unknown>[])
              subscriber.next(event as unknown as BaseEvent);
            continue;
          }
          // A stream arrives in pieces: give the page a frame between events.
          await new Promise((resolve) => setTimeout(resolve, 15));
          subscriber.next(entry as unknown as BaseEvent);
        }
        subscriber.next({ type: EventType.RUN_FINISHED, ...ids } as BaseEvent);
        subscriber.complete();
      })();
      return () => {
        stopped = true;
      };
    });
  }
}

const bot = new StockBot({
  agentId: "bot",
  threadId: THREAD,
  initialMessages: page.__seed ?? [],
});
// A run of the Bot's already going as the page opens, not sent from it: held open for good.
if (PENDING) {
  page.__turns.push([{ gate: true }]);
  void bot.runAgent();
}
page.__messages = () => JSON.parse(JSON.stringify(bot.messages));
page.__running = () => bot.isRunning;

const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});

function Conversation() {
  const { copilotkit } = useCopilotKit();
  const [messages, setMessages] = useState<Message[]>(() => [...bot.messages]);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  // `replaying` as of now, as the conversation screen keeps it, for the canvas to ask at any moment.
  const replaying = useRef(query.has("carried"));
  const [, setReplaying] = useState(replaying.current);
  const live = useCallback(() => bot.isRunning && !replaying.current, []);
  // The person's messages sent from this page, as the conversation screen keeps them. A carried
  // conversation's turn was sent elsewhere: the join finds it going.
  const sentHere = useRef(new Set<string>());
  const sent = useCallback(() => sentHere.current, []);
  useEffect(() => {
    const working = (now: boolean) => {
      if (LAG > 0) setTimeout(() => setBusy(now), LAG);
      else setBusy(now);
    };
    const subscription = bot.subscribe({
      onRunInitialized: () => working(true),
      onRunFinalized: () => working(false),
      onMessagesChanged: ({ messages: now }) => setMessages([...now]),
    });
    page.__carry = () => {
      replaying.current = false;
      setReplaying(false);
    };
    // An older page read as the person scrolls back, put in front of what the agent holds, as the
    // conversation screen's `loadOlder` does.
    page.__older = (older: Message[]) => {
      bot.setMessages([...older, ...bot.messages]);
      setMessages([...bot.messages]);
    };
    page.__ask = async (text: string) => {
      // Counted, not timed: the test pins the page's clock.
      const id = `asked-${bot.messages.length}`;
      if (!query.has("carried")) sentHere.current.add(id);
      bot.addMessage({ id, role: "user", content: text });
      setMessages([...bot.messages]);
      await copilotkit.runAgent({ agent: bot });
    };
    return () => subscription.unsubscribe();
  }, [copilotkit]);
  const canvas = useMemo(() => ({ open: () => setOpen(true) }), []);
  return (
    <CanvasContext.Provider value={canvas}>
      <CanvasHost
        agentId="bot"
        live={live}
        messages={messages}
        sent={sent}
        onOpen={canvas.open}
        threadId={THREAD}
      />
      <DetailPanel
        detail={<CanvasPanel threadId={THREAD} />}
        detailWidth={560}
        onClose={() => setOpen(false)}
        open={open}
        title={<CanvasTitle threadId={THREAD} />}
      >
        {/*
         * The conversation screen's header: its name, then the canvas's button, the Computer's and
         * the Bot's, in the screen's order and with the screen's own Computer button beside it.
         */}
        <div
          className="min-h-12 border-b border-border sticky top-0 flex flex-row items-center justify-between px-3 py-2 gap-2"
          data-slot="conversation-header"
        >
          <span className="min-w-0 text-sm tracking-tight truncate">
            Business Intelligence
          </span>
          <div className="flex shrink-0 flex-row gap-1.5">
            <CanvasButton
              onOpenChange={setOpen}
              open={open}
              threadId={THREAD}
            />
            <ComputerChatControls
              computerId="bot"
              noComputers
              onOpenChange={() => {}}
              open={false}
            />
            <Button
              aria-label="This conversation's Bot"
              size="icon"
              variant="ghost"
            >
              <IconSettings className="size-4.5" />
            </Button>
          </div>
        </div>
        <ConversationView
          busy={busy}
          channelId="channel-canvas"
          messages={messages}
          onSubmit={async () => {}}
          pending={busy}
          stoppable={busy}
          threadId={THREAD}
        />
      </DetailPanel>
    </CanvasContext.Provider>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider
        agents__unsafe_dev_only={{ bot }}
        runtimeUrl="/api/copilotkit"
        {...generativeUiProviderOptions(true)}
      >
        <SurfaceLifecycle />
        <CopilotChatConfigurationProvider agentId="bot" threadId={THREAD}>
          <TooltipProvider>
            <div className="flex h-svh flex-col bg-background text-foreground">
              <Conversation />
            </div>
          </TooltipProvider>
        </CopilotChatConfigurationProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
