import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  AbstractAgent,
  type BaseEvent,
  CopilotKitProvider,
  EventType,
  type RunAgentInput,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { Observable, ReplaySubject } from "rxjs";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { useReconnecting } from "@/lib/copilot/reconnecting";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { settleReactWork } from "./settle-react-work";

/**
 * While a Bot waits to try its model again, the turn's live line says "Reconnecting…".
 *
 * Reported in dogfooding: a Bot stopped mid-turn when its model connection dropped, and the person
 * had to press Carry on. The Bot now tries again by itself, and its run says so in plain AG-UI
 * (`CUSTOM` `openbot.reconnecting`, then `openbot.reconnected`), so any Bot can, built in or
 * connected. These feed those events through a real AG-UI agent, the same subscriber the
 * conversation screen uses, and the real transcript.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // The transcript asks whether OpenBot is waiting on the person; nothing is.
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const approvals = approvalInboxResponse(url.pathname, {
        enabled: false,
        requests: [],
        rules: [],
        teamRules: [],
        questions: [],
      });
      if (approvals) return approvals;
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  forgetOpenedLines();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** A Bot whose one run says what the test tells it to, when the test tells it to. */
class DroppingBot extends AbstractAgent {
  private said = new ReplaySubject<BaseEvent>();
  private ids = { threadId: "thread-1", runId: "run-1" };
  constructor() {
    super({
      agentId: "bot",
      threadId: "thread-1",
      initialMessages: [
        { id: "u1", role: "user", content: "Summarize the quarter." },
      ],
    });
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    this.ids = { threadId: input.threadId, runId: input.runId };
    return new Observable<BaseEvent>((subscriber) => {
      const hearing = this.said.subscribe(subscriber);
      return () => hearing.unsubscribe();
    });
  }
  say(event: Record<string, unknown>) {
    this.said.next(event as unknown as BaseEvent);
  }
  started() {
    this.say({ type: EventType.RUN_STARTED, ...this.ids });
  }
  reconnecting(attempt: number) {
    this.say({
      type: EventType.CUSTOM,
      name: "openbot.reconnecting",
      value: { attempt, attempts: 4, retryInMs: 2000 },
    });
  }
  reconnected() {
    this.say({
      type: EventType.CUSTOM,
      name: "openbot.reconnected",
      value: {},
    });
  }
  words(id: string, text: string) {
    this.say({
      type: EventType.TEXT_MESSAGE_START,
      messageId: id,
      role: "assistant",
    });
    this.say({
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: id,
      delta: text,
    });
  }
  wordsEnd(id: string) {
    this.say({ type: EventType.TEXT_MESSAGE_END, messageId: id });
  }
  finished() {
    this.say({ type: EventType.RUN_FINISHED, ...this.ids });
    this.said.complete();
  }
  failed(message: string) {
    this.say({ type: EventType.RUN_ERROR, message });
    this.said.complete();
  }
}

/** The conversation as the screen wires it: the agent's messages and run, and `useReconnecting`. */
function Conversation({ agent }: { agent: DroppingBot }) {
  const reconnecting = useReconnecting(agent);
  const [messages, setMessages] = useState<Message[]>(() => [
    ...agent.messages,
  ]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const subscription = agent.subscribe({
      onRunInitialized: () => setBusy(true),
      onRunFinalized: () => setBusy(false),
      onMessagesChanged: ({ messages: now }) => setMessages([...now]),
    });
    return () => subscription.unsubscribe();
  }, [agent]);
  return (
    <ChatTranscript
      busy={busy}
      messages={messages}
      reconnecting={reconnecting}
      restoring={false}
    />
  );
}

function open(agent: DroppingBot) {
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <Conversation agent={agent} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

const SHIMMER = "tool-line-running";

/** The turn's live line, the one `role="status"` line that shimmers. */
/**
 * What the turn's line says while the run is going, as a screen reader is told it (`TurnLine`): the
 * line itself shimmers. Nothing while nothing is going.
 */
function liveLine(): HTMLElement | null {
  const status = document.querySelector<HTMLElement>(
    '[data-slot="turn-line"][data-running] > summary [role="status"]',
  );
  if (!status) return null;
  expect(status.closest(`.${SHIMMER}`)).not.toBeNull();
  return status;
}

test("while the Bot waits to reconnect, the live line says Reconnecting…, then Thinking again once it is back", async () => {
  const bot = new DroppingBot();
  const view = open(bot);
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = bot.runAgent().catch(() => undefined);
    bot.started();
  });
  await waitFor(() => expect(liveLine()?.textContent).toBe("Thinking…"));

  // The model's connection dropped: the same line, same shimmer, same role, says so.
  await act(async () => bot.reconnecting(1));
  await waitFor(() => expect(liveLine()?.textContent).toBe("Reconnecting…"));
  // A second try is still the same quiet line, not a second one.
  await act(async () => bot.reconnecting(2));
  expect(view.getAllByRole("status")).toHaveLength(1);
  expect(liveLine()?.textContent).toBe("Reconnecting…");

  // The retried call answers.
  await act(async () => bot.reconnected());
  await waitFor(() => expect(liveLine()?.textContent).toBe("Thinking…"));
  expect(view.queryByText("Reconnecting…")).toBeNull();

  await act(async () => {
    bot.finished();
    await running;
  });
  await waitFor(() => expect(liveLine()).toBeNull());
});

test("mid-turn, the turn's line above what the Bot already said says Reconnecting…, and stops when the Bot speaks again or the run ends", async () => {
  const bot = new DroppingBot();
  const view = open(bot);
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = bot.runAgent().catch(() => undefined);
    bot.started();
    bot.words("a1", "Revenue grew 12% this quarter.");
    bot.wordsEnd("a1");
  });
  await view.findByText("Revenue grew 12% this quarter.");
  // The Bot's words are the last thing on screen, and the turn's line above them says it is writing.
  expect(liveLine()?.textContent).toBe("Writing…");

  // Its next model call dropped.
  await act(async () => bot.reconnecting(1));
  await waitFor(() => expect(liveLine()?.textContent).toBe("Reconnecting…"));

  // No `openbot.reconnected`: the next words alone mean it is back.
  await act(async () => bot.words("a2", "Costs held flat."));
  await view.findByText("Costs held flat.");
  expect(view.queryByText("Reconnecting…")).toBeNull();

  // Dropped again, and the run ends while it waits: nothing is left saying it.
  await act(async () => {
    bot.wordsEnd("a2");
    bot.reconnecting(1);
  });
  await waitFor(() => expect(liveLine()?.textContent).toBe("Reconnecting…"));
  await act(async () => {
    bot.finished();
    await running;
  });
  await waitFor(() => expect(view.queryByText("Reconnecting…")).toBeNull());
  expect(liveLine()).toBeNull();
});

test("when the tries run out, the run's error ends Reconnecting…", async () => {
  const bot = new DroppingBot();
  const view = open(bot);
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = bot.runAgent().catch(() => undefined);
    bot.started();
    bot.reconnecting(4);
  });
  await waitFor(() => expect(liveLine()?.textContent).toBe("Reconnecting…"));
  await act(async () => {
    bot.failed("The connection to Anthropic dropped. Ask the Bot to carry on.");
    await running;
  });
  await waitFor(() => expect(view.queryByText("Reconnecting…")).toBeNull());
});
