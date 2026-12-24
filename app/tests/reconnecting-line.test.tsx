import { afterAll, afterEach, beforeAll, expect, jest, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  AbstractAgent,
  type BaseEvent,
  CopilotKitProvider,
  EventType,
  type RunAgentInput,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { formatTime } from "@openbot/shared/time-text";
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
 * While a Bot waits to ask its model again, the turn's live line counts the wait down, as Claude
 * Code's does: "Retrying in 2s · attempt 1/4", then "Retrying in 1s", then "Retrying now".
 *
 * Reported in dogfooding: a Bot stopped mid-turn when its model connection dropped, and the person
 * had to press Continue. The Bot now tries again by itself, and its run says so in plain AG-UI
 * (`CUSTOM` `openbot.reconnecting`, then `openbot.reconnected`), so any Bot can, built in or
 * connected. These feed those events through a real AG-UI agent, the same subscriber the
 * conversation screen uses, and the real transcript. A Bot that sends no usable numbers (an older
 * one sends `{}`) gets the plain "Reconnecting…" it always had.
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

/** This test runs on a fake clock, put back after it. */
let fakeClock = false;
function fakeTheClock() {
  jest.useFakeTimers();
  fakeClock = true;
}

afterEach(() => {
  cleanup();
  if (fakeClock) {
    // What a test on the fake clock left waiting runs before the real one is back, so nothing hangs.
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    fakeClock = false;
  }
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
  reconnecting(
    attempt: number,
    value: unknown = { attempt, attempts: 4, retryInMs: 2000 },
  ) {
    this.say({
      type: EventType.CUSTOM,
      name: "openbot.reconnecting",
      value,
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
  /** A step the Bot took and its answer, as a run sends one: a call, then the tool's result. */
  step(id: string, name: string) {
    this.say({
      type: EventType.TOOL_CALL_START,
      toolCallId: id,
      toolCallName: name,
      parentMessageId: `${id}-asked`,
    });
    this.say({ type: EventType.TOOL_CALL_ARGS, toolCallId: id, delta: "{}" });
    this.say({ type: EventType.TOOL_CALL_END, toolCallId: id });
    this.say({
      type: EventType.TOOL_CALL_RESULT,
      messageId: `${id}-answer`,
      toolCallId: id,
      content: "3 files",
      role: "tool",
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
function liveLine(): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[role="status"].${SHIMMER}`);
}

/**
 * The words the live line shows. A retry's countdown is shown to the eye and told to a screen reader
 * once per attempt (`retryingAnnouncement`), so the shown words are the hidden-from-readers part.
 */
function shownText(line: HTMLElement | null): string | null | undefined {
  return (
    line?.querySelector('[aria-hidden="true"]')?.textContent ??
    line?.textContent
  );
}

/** What a screen reader is told by the live line. */
function toldText(line: HTMLElement | null): string | null | undefined {
  return line?.querySelector(".sr-only")?.textContent ?? line?.textContent;
}

/** Any line counting a retry down, wherever it is drawn. */
const RETRYING = /^Retrying (in \d+s|now)/;

/** Let `ms` of the clock go by, with React drawing what it brings. */
async function pass(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  });
}

test("while the Bot waits to ask its model again, the live line counts the wait down, then says Thinking again once it is back", async () => {
  const bot = new DroppingBot();
  const view = open(bot);
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = bot.runAgent().catch(() => undefined);
    bot.started();
  });
  await waitFor(() => expect(shownText(liveLine())).toBe("Thinking"));

  // The model's connection dropped: the same line, same shimmer, same role, says so.
  await act(async () => bot.reconnecting(1));
  await waitFor(() =>
    expect(shownText(liveLine())).toMatch(
      /^Retrying (in [12]s|now) · attempt 1\/4$/,
    ),
  );
  // A second try is still the same quiet line, not a second one, with the new attempt.
  await act(async () => bot.reconnecting(2));
  expect(view.getAllByRole("status")).toHaveLength(1);
  expect(shownText(liveLine())).toMatch(
    /^Retrying (in [12]s|now) · attempt 2\/4$/,
  );

  // The retried call answers.
  await act(async () => bot.reconnected());
  await waitFor(() => expect(shownText(liveLine())).toBe("Thinking"));
  expect(view.queryByText(RETRYING)).toBeNull();

  await act(async () => {
    bot.finished();
    await running;
  });
  await waitFor(() => expect(liveLine()).toBeNull());
});

test("mid-turn, under what the Bot already said, the countdown shows and goes when the Bot speaks again or the run ends", async () => {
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
  // The Bot's words are the last thing on screen: nothing else says it is working.
  expect(liveLine()).toBeNull();

  // Its next model call dropped.
  await act(async () => bot.reconnecting(1));
  await waitFor(() => expect(shownText(liveLine())).toMatch(RETRYING));

  // No `openbot.reconnected`: the next words alone mean it is back.
  await act(async () => bot.words("a2", "Costs held flat."));
  await view.findByText("Costs held flat.");
  expect(view.queryByText(RETRYING)).toBeNull();

  // Dropped again, and the run ends while it waits: nothing is left saying it.
  await act(async () => {
    bot.wordsEnd("a2");
    bot.reconnecting(1);
  });
  await waitFor(() => expect(shownText(liveLine())).toMatch(RETRYING));
  await act(async () => {
    bot.finished();
    await running;
  });
  await waitFor(() => expect(view.queryByText(RETRYING)).toBeNull());
  expect(liveLine()).toBeNull();
});

test("when the tries run out, the run's error ends the countdown", async () => {
  const bot = new DroppingBot();
  const view = open(bot);
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = bot.runAgent().catch(() => undefined);
    bot.started();
    bot.reconnecting(4);
  });
  await waitFor(() => expect(shownText(liveLine())).toMatch(/· attempt 4\/4$/));
  await act(async () => {
    bot.failed("The connection to Anthropic dropped. Ask the Bot to carry on.");
    await running;
  });
  await waitFor(() => expect(view.queryByText(RETRYING)).toBeNull());
});

test("the countdown goes down once a second, on the second, to Retrying now, and each new attempt starts its own", async () => {
  fakeTheClock();
  const bot = new DroppingBot();
  open(bot);
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = bot.runAgent().catch(() => undefined);
    bot.started();
    bot.reconnecting(2, { attempt: 2, attempts: 10, retryInMs: 3000 });
  });
  await pass(0);
  expect(shownText(liveLine())).toBe("Retrying in 3s · attempt 2/10");
  // Checked a little either side of each second: the clock itself may move a millisecond.
  await pass(900);
  expect(shownText(liveLine())).toBe("Retrying in 3s · attempt 2/10");
  await pass(200);
  expect(shownText(liveLine())).toBe("Retrying in 2s · attempt 2/10");
  await pass(1000);
  expect(shownText(liveLine())).toBe("Retrying in 1s · attempt 2/10");
  // A screen reader is told the attempt once, never each second the countdown ticks.
  expect(toldText(liveLine())).toBe("Retrying, attempt 2 of 10");
  await pass(1000);
  expect(shownText(liveLine())).toBe("Retrying now · attempt 2/10");
  expect(toldText(liveLine())).toBe("Retrying, attempt 2 of 10");
  // The try is under way: it stays "now" until the Bot says what came of it.
  await pass(5000);
  expect(shownText(liveLine())).toBe("Retrying now · attempt 2/10");

  // That try didn't get through either: the next wait counts down from its own start.
  await act(async () =>
    bot.reconnecting(3, { attempt: 3, attempts: 10, retryInMs: 2500 }),
  );
  await pass(0);
  expect(shownText(liveLine())).toBe("Retrying in 3s · attempt 3/10");
  await pass(400);
  expect(shownText(liveLine())).toBe("Retrying in 3s · attempt 3/10");
  // Half a second in, 2s are left: the number changes there, not a whole second after the event.
  await pass(200);
  expect(shownText(liveLine())).toBe("Retrying in 2s · attempt 3/10");
  await pass(1000);
  expect(shownText(liveLine())).toBe("Retrying in 1s · attempt 3/10");

  await act(async () => bot.reconnected());
  await pass(0);
  expect(shownText(liveLine())).toBe("Thinking");
  await act(async () => {
    bot.finished();
    await running;
  });
});

test("a Bot that sends no usable numbers gets the plain line, and only the numbers it sent sanely are shown", async () => {
  const bot = new DroppingBot();
  let running: Promise<unknown> = Promise.resolve();
  open(bot);
  await act(async () => {
    running = bot.runAgent().catch(() => undefined);
    bot.started();
  });
  await waitFor(() => expect(shownText(liveLine())).toBe("Thinking"));

  // An older Bot says it is reconnecting and nothing more.
  for (const value of [
    {},
    null,
    "soon",
    // No wait anyone can be told of: not a number, below zero, endless, or over a day.
    { attempt: 1, attempts: 4, retryInMs: "2000" },
    { attempt: 1, attempts: 4, retryInMs: -5 },
    { attempt: 1, attempts: 4, retryInMs: Number.NaN },
    { attempt: 1, attempts: 4, retryInMs: Number.POSITIVE_INFINITY },
    { attempt: 1, attempts: 4, retryInMs: 26 * 60 * 60 * 1000 },
    { reason: "usage_limit", retryInMs: 26 * 60 * 60 * 1000 },
  ]) {
    await act(async () => bot.reconnecting(1, value));
    await waitFor(() => expect(shownText(liveLine())).toBe("Reconnecting…"));
    await act(async () => bot.reconnected());
    await waitFor(() => expect(shownText(liveLine())).toBe("Thinking"));
  }

  // A wait it can count, with attempts that make no sense: the wait alone.
  for (const value of [
    { retryInMs: 4000 },
    { attempt: 5, attempts: 3, retryInMs: 4000 },
    { attempt: 0, attempts: 3, retryInMs: 4000 },
    { attempt: 1.5, attempts: 3, retryInMs: 4000 },
    { attempt: 1, attempts: "3", retryInMs: 4000 },
    { attempt: 1, retryInMs: 4000 },
  ]) {
    await act(async () => bot.reconnecting(1, value));
    await waitFor(() =>
      expect(shownText(liveLine())).toMatch(/^Retrying in [34]s$/),
    );
    await act(async () => bot.reconnected());
    await waitFor(() => expect(shownText(liveLine())).toBe("Thinking"));
  }

  // A wait of nothing: it is trying now.
  await act(async () =>
    bot.reconnecting(1, { attempt: 1, attempts: 2, retryInMs: 0 }),
  );
  await waitFor(() =>
    expect(shownText(liveLine())).toBe("Retrying now · attempt 1/2"),
  );

  await act(async () => {
    bot.finished();
    await running;
  });
  await waitFor(() => expect(liveLine()).toBeNull());
});

/*
 * A WAIT BOUNDED BY TIME. When the provider is out of capacity, the Bot waits it out with backoff
 * that grows to five minutes, and when the plan's usage limit is reached it waits for the reset, as
 * Claude Code does (code.claude.com/docs/en/errors, "Tune retry behavior"; interactive-mode, "Wait
 * for a usage limit to reset"). Before, a five-minute wait read "Retrying in 287s", and a wait for a
 * reset hours away read "Reconnecting…" with no idea of when.
 */
test("a wait of minutes counts down in minutes and seconds, and says it again each heartbeat without starting over", async () => {
  fakeTheClock();
  const bot = new DroppingBot();
  open(bot);
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = bot.runAgent().catch(() => undefined);
    bot.started();
    bot.reconnecting(1, { reason: "provider_down", retryInMs: 252_000 });
  });
  await pass(0);
  expect(shownText(liveLine())).toBe("Retrying in 4m 12s");
  expect(toldText(liveLine())).toBe("Retrying");
  await pass(30_000);
  expect(shownText(liveLine())).toBe("Retrying in 3m 42s");
  // The Bot's heartbeat, with the time left: the same line, the same count.
  await act(async () =>
    bot.reconnecting(1, { reason: "provider_down", retryInMs: 222_000 }),
  );
  await pass(0);
  expect(shownText(liveLine())).toBe("Retrying in 3m 42s");
  await pass(222_000);
  expect(shownText(liveLine())).toBe("Retrying now");
  await act(async () => bot.reconnected());
  await pass(0);
  expect(shownText(liveLine())).toBe("Thinking");
  await act(async () => {
    bot.finished();
    await running;
  });
});

test("a plan's usage limit says when the Bot continues, by the person's clock, and a reason it doesn't know is left out", async () => {
  fakeTheClock();
  jest.setSystemTime(new Date(2026, 11, 15, 13, 0, 0));
  const bot = new DroppingBot();
  open(bot);
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = bot.runAgent().catch(() => undefined);
    bot.started();
    // Resets at 3:45 this afternoon.
    bot.reconnecting(1, { reason: "usage_limit", retryInMs: 165 * 60_000 });
  });
  await pass(0);
  const at = formatTime(new Date(2026, 11, 15, 15, 45), {
    hour: "numeric",
    minute: "2-digit",
  });
  expect(shownText(liveLine())).toBe(`Usage limit · continuing at ${at}`);
  expect(toldText(liveLine())).toBe(
    `Usage limit reached. Continuing automatically at ${at}`,
  );
  await pass(165 * 60_000);
  expect(shownText(liveLine())).toBe("Usage limit · continuing now");

  // A reset tomorrow names the day.
  await act(async () =>
    bot.reconnecting(1, { reason: "usage_limit", retryInMs: 20 * 60 * 60_000 }),
  );
  await pass(0);
  const tomorrow = formatTime(new Date(Date.now() + 20 * 60 * 60_000), {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  expect(shownText(liveLine())).toBe(`Usage limit · continuing at ${tomorrow}`);

  // A reason from a later version: the countdown alone.
  await act(async () =>
    bot.reconnecting(1, { reason: "solar_flare", retryInMs: 4000 }),
  );
  await pass(0);
  expect(shownText(liveLine())).toBe("Retrying in 4s");
  await act(async () => {
    bot.finished();
    await running;
  });
});

/*
 * A conversation's turn with steps in it is one folded line that says what the Bot is doing
 * ("Thinking" between steps, `WorkedFor`), and no line of its own is drawn under it. That line is
 * where the wait is counted down.
 */
test("after a step, the turn's own line counts the wait down in place of Thinking, and says Thinking again after", async () => {
  fakeTheClock();
  const bot = new DroppingBot();
  const view = open(bot);
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = bot.runAgent().catch(() => undefined);
    bot.started();
    bot.step("call-1", "list_files");
  });
  await pass(0);
  // The step is answered and the Bot works out its next move: the step's line says Thinking.
  expect(view.getByRole("status").textContent).toBe("Thinking");
  expect(liveLine()).toBeNull();

  await act(async () =>
    bot.reconnecting(1, { attempt: 1, attempts: 4, retryInMs: 2000 }),
  );
  await pass(0);
  // The same line, one status, counting down; no second line under it.
  expect(view.getAllByRole("status")).toHaveLength(1);
  expect(view.getByRole("status").textContent).toBe(
    "Retrying in 2s · attempt 1/4",
  );
  await pass(1000);
  expect(view.getByRole("status").textContent).toBe(
    "Retrying in 1s · attempt 1/4",
  );

  await act(async () => bot.reconnected());
  await pass(0);
  expect(view.getByRole("status").textContent).toBe("Thinking");
  await act(async () => {
    bot.finished();
    await running;
  });
  await pass(0);
  expect(view.queryByText(RETRYING)).toBeNull();
});
