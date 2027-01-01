import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  CopilotKitProvider,
  EventType,
  type RunAgentInput,
  useCopilotKit,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Observable, ReplaySubject } from "rxjs";
import { BotChatTranscript } from "@/components/channels/bot-chat-transcript";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's own page (/bot) shows what a run says about itself, as the conversation screen does: the
 * retry countdown while the Bot waits to ask its model again, and the note above an answer given on
 * another model because its own was at capacity.
 *
 * FOUND IN THE LIVE OVERLOAD CHECK (15 Dec 2026), Claude Opus 5.5 answering Anthropic's own 529
 * `overloaded_error` three times, Claude Sonnet 5.5 answering after. The conversation screen showed
 * "Retrying in 1s · attempt 1/10" and then "Claude Opus 5.5 is in high demand right now, so Claude
 * Sonnet 5.5 answered instead." The same run on /bot, the packaged chat, showed neither: its
 * countdown and its note reached the browser, and the page drew only the answer. Each screen had
 * wired the two by hand; the packaged chat never was.
 *
 * The run here says what the server said on that check, in its order: two waits, the move, the call
 * answering, the answer. It goes through a real AG-UI agent, CopilotKit's real provider and the real
 * packaged chat, as /bot draws it (`BotChatTranscript`).
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // Nothing this page reads is needed here: the model catalogue's names fall back to the picker's rule.
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "not served" }, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** A Bot whose one run says what the test tells it to, when the test tells it to. */
class BusyModelBot extends AbstractAgent {
  private said = new ReplaySubject<BaseEvent>();
  private ids = { threadId: "thread-1", runId: "run-1" };
  constructor() {
    super({ agentId: "bot", threadId: "thread-1" });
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
  custom(name: string, value: unknown) {
    this.say({ type: EventType.CUSTOM, name, value });
  }
  answer(id: string, text: string) {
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
    this.say({ type: EventType.TEXT_MESSAGE_END, messageId: id });
  }
  finished() {
    this.say({ type: EventType.RUN_FINISHED, ...this.ids });
    this.said.complete();
  }
}

type Core = ReturnType<typeof useCopilotKit>["copilotkit"];

/** The Bot's page as /bot draws its conversation, with the core that starts a run on it. */
async function openBotPage(bot: BusyModelBot) {
  let core: Core | undefined;
  function Hold() {
    core = useCopilotKit().copilotkit;
    return null;
  }
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider agents__unsafe_dev_only={{ bot }}>
        <Hold />
        <BotChatTranscript
          agentId="bot"
          onFirstSend={() => {}}
          threadId="thread-1"
        />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(core).toBeDefined());
  return { view, core: core as Core };
}

test("/bot counts a retry down and notes the model a busy one handed the turn to", async () => {
  const bot = new BusyModelBot();
  const { view, core } = await openBotPage(bot);

  let run: Promise<unknown> = Promise.resolve();
  await act(async () => {
    run = core.runAgent({ agent: bot });
    bot.started();
    // The first wait, as the server says it after Opus answered 529 once.
    bot.custom("openbot.reconnecting", {
      attempt: 1,
      attempts: 10,
      retryInMs: 4000,
    });
  });

  // The countdown, where the chat's cursor would be, told to a screen reader once per attempt.
  const countdown = await waitFor(() => {
    const line = view
      .getAllByRole("status")
      .find((status) => status.textContent?.includes("Retrying in"));
    expect(line).toBeDefined();
    return line as HTMLElement;
  });
  expect(countdown.textContent).toContain("Retrying in 4s · attempt 1/10");
  expect(countdown.textContent).toContain("Retrying, attempt 1 of 10");

  await act(async () => {
    bot.custom("openbot.reconnecting", {
      attempt: 2,
      attempts: 10,
      retryInMs: 4000,
    });
  });
  await waitFor(() =>
    expect(countdown.isConnected ? countdown.textContent : "").toContain(
      "attempt 2/10",
    ),
  );

  // The third 529: the rest of the turn goes to Sonnet, which answers.
  await act(async () => {
    bot.custom("openbot.model-fallback", {
      from: "claude-opus-5-5",
      to: "claude-sonnet-5-5",
      category: "overloaded",
    });
    bot.custom("openbot.reconnected", {});
    bot.answer(
      "answer-1",
      "Busy servers ask you to wait so nobody's request is dropped.",
    );
    bot.finished();
  });
  await act(async () => {
    await run;
  });

  const note = await view.findByRole("note", { name: "Note from OpenBot" });
  expect(note.textContent).toBe(
    "Claude Opus 5.5 is in high demand right now, so Claude Sonnet 5.5 answered instead.",
  );
  // Above the answer it explains, and the countdown is gone.
  const answer = view.getByText(
    "Busy servers ask you to wait so nobody's request is dropped.",
  );
  expect(
    note.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(view.queryByText(/Retrying in/)).toBeNull();
});

/*
 * The note that part of the Bot didn't load (`lib/copilot/parts-not-loaded.ts`) is said in the same
 * place as a move, so /bot draws it too, above the answer it explains: the same run on the
 * conversation screen does (`parts-not-loaded-notice.test.tsx`).
 */
test("/bot notes the part of the Bot that didn't load above the answer given without it", async () => {
  const bot = new BusyModelBot();
  const { view, core } = await openBotPage(bot);

  let run: Promise<unknown> = Promise.resolve();
  await act(async () => {
    run = core.runAgent({ agent: bot });
    bot.started();
    // A part with no screen of its own, so the note has no button to follow.
    bot.custom("openbot.parts-not-loaded", {
      parts: [{ part: "tools", reason: "slow" }],
    });
    bot.answer("answer-1", "Here is what I can do without those tools.");
    bot.finished();
  });
  await act(async () => {
    await run;
  });

  const note = await view.findByRole("note", { name: "Note from OpenBot" });
  expect(note.getAttribute("data-row")).toBe("parts-not-loaded");
  const answer = view.getByText("Here is what I can do without those tools.");
  expect(
    note.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});
