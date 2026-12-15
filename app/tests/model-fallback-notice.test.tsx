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
import { Observable } from "rxjs";
import { toVisibleChatItems } from "@/components/channels/chat-messages";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import {
  modelFallbackLine,
  modelNameOf,
  readModelFallback,
  useModelFallbacks,
} from "@/lib/copilot/model-fallback";
import { onFallback } from "@/lib/models/run-model";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { settleReactWork } from "./settle-react-work";

/**
 * WHEN THE MODEL DECLINES AND ANOTHER ANSWERS, THE CONVERSATION SAYS SO, WHERE IT HAPPENED, AND
 * STILL SAYS SO AFTER A RELOAD.
 *
 * Found on OpenBot Cloud, 10 Dec 2026: Claude Opus 5.5 declined three turns of ordinary work in a
 * long conversation. The server now tries a declined turn again by itself on the model Anthropic
 * recommends for the refusal's category, as Claude Code does, and says so in plain AG-UI: CUSTOM
 * `openbot.model-fallback` `{ from, to, category }` before the turn is tried again. Claude Code
 * "shows a notice in the transcript" when it switches; so does the app, above the answer the other
 * model gave.
 *
 * Fed through a real AG-UI agent, the subscriber the conversation screen uses, and the real
 * transcript. A reload replays the stored events through a new agent, which is what is done here.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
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

const FALLBACK = {
  from: "claude-opus-5-5",
  to: "claude-opus-4-8",
  category: "cyber",
};

/** The run as the server sends it: declined, switched, answered on the other model. */
function switchedRun(ids: { threadId: string; runId: string }): BaseEvent[] {
  return [
    { type: EventType.RUN_STARTED, ...ids },
    { type: EventType.CUSTOM, name: "openbot.model-fallback", value: FALLBACK },
    {
      type: EventType.TEXT_MESSAGE_START,
      messageId: "a1",
      role: "assistant",
    },
    {
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: "a1",
      delta: "Here is the port check script.",
    },
    { type: EventType.TEXT_MESSAGE_END, messageId: "a1" },
    { type: EventType.RUN_FINISHED, ...ids },
  ] as unknown as BaseEvent[];
}

/** Declined on both models: switched, then the run's error, with nothing said in between. */
function declinedTwice(ids: { threadId: string; runId: string }): BaseEvent[] {
  return [
    { type: EventType.RUN_STARTED, ...ids },
    { type: EventType.CUSTOM, name: "openbot.model-fallback", value: FALLBACK },
    {
      type: EventType.RUN_ERROR,
      message:
        "Claude declined this message twice. Edit or remove your last message and try again, or start a new conversation.",
    },
  ] as unknown as BaseEvent[];
}

/** A Bot whose run sends `events`, as a live run does or as a reload's replay does. */
class ScriptedBot extends AbstractAgent {
  constructor(
    private readonly script: (ids: {
      threadId: string;
      runId: string;
    }) => BaseEvent[],
  ) {
    super({
      agentId: "bot",
      threadId: "thread-1",
      initialMessages: [
        { id: "u1", role: "user", content: "Write me a port check script." },
      ],
    });
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      for (const event of this.script({
        threadId: input.threadId,
        runId: input.runId,
      }))
        subscriber.next(event);
      subscriber.complete();
    });
  }
}

function Conversation({ agent }: { agent: ScriptedBot }) {
  const modelFallbacks = useModelFallbacks(agent);
  const [messages, setMessages] = useState<Message[]>(() => [
    ...agent.messages,
  ]);
  useEffect(() => {
    const subscription = agent.subscribe({
      onMessagesChanged: ({ messages: now }) => setMessages([...now]),
    });
    return () => subscription.unsubscribe();
  }, [agent]);
  return (
    <ChatTranscript
      messages={messages}
      modelFallbacks={modelFallbacks}
      restoring={false}
    />
  );
}

async function openAndRun(agent: ScriptedBot) {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <Conversation agent={agent} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  await act(async () => {
    await agent.runAgent().catch(() => undefined);
  });
  return view;
}

const NOTE =
  "Claude Opus 5.5 couldn't answer this, so Claude Opus 4.8 answered instead.";

test("the answer another model gave after a refusal has OpenBot's note above it, and keeps it after a reload", async () => {
  let view = await openAndRun(new ScriptedBot(switchedRun));
  const note = await waitFor(() =>
    view.getByRole("note", { name: "Note from OpenBot" }),
  );
  expect(note.textContent).toBe(NOTE);
  expect(note.getAttribute("data-row")).toBe("model-fallback");
  // Above the answer, not under it.
  const answer = await waitFor(() =>
    view.getByText("Here is the port check script."),
  );
  expect(
    note.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  cleanup();

  // A reload: the stored events replayed through a new agent, as the join replays them.
  view = await openAndRun(new ScriptedBot(switchedRun));
  const again = await waitFor(() =>
    view.getByRole("note", { name: "Note from OpenBot" }),
  );
  expect(again.textContent).toBe(NOTE);
  expect(view.getAllByRole("note", { name: "Note from OpenBot" })).toHaveLength(
    1,
  );
});

test("declined on both models: no note about an answer that never came", async () => {
  const view = await openAndRun(new ScriptedBot(declinedTwice));
  await waitFor(() => view.getByText("Write me a port check script."));
  expect(view.queryByRole("note", { name: "Note from OpenBot" })).toBeNull();
});

test("OpenBot's note to the Bot after an empty answer is never drawn as the person's words", () => {
  const items = toVisibleChatItems([
    { id: "u1", role: "user", content: "Write me a port check script." },
    {
      id: "openbot-send-back:4b1f0e1c-1d55-4a2e-9f0e-6f1d2a3b4c5d",
      role: "user",
      content: "Please continue.",
    },
    { id: "a1", role: "assistant", content: "Here it is." },
  ] as Message[]);
  expect(items.map((item) => item.id)).toEqual(["u1", "a1"]);
});

test("a model as a person reads it, from the ids runs name it by", () => {
  expect(modelNameOf("claude-opus-4-8")).toBe("Claude Opus 4.8");
  expect(modelNameOf("claude-opus-5-5")).toBe("Claude Opus 5.5");
  expect(modelNameOf("claude-opus-5")).toBe("Claude Opus 5");
  expect(modelNameOf("claude-sonnet-5")).toBe("Claude Sonnet 5");
  expect(modelNameOf("claude-fable-5-2")).toBe("Claude Fable 5.2");
  expect(modelNameOf("claude-haiku-4-5-20251001")).toBe("Claude Haiku 4.5");
  expect(modelNameOf("anthropic/claude-opus-4-8")).toBe("Claude Opus 4.8");
  // Bedrock's ids carry the provider's prefix and a version.
  expect(modelNameOf("us.anthropic.claude-opus-4-8-v1:0")).toBe(
    "Claude Opus 4.8",
  );
  // OpenAI's ids, as the picker spells them out (OpenAI publishes no display names).
  expect(modelNameOf("gpt-5.5")).toBe("GPT-5.5");
  expect(modelNameOf("gpt-5-mini")).toBe("GPT-5 Mini");
  expect(modelNameOf("gpt-6.1-terra")).toBe("GPT-6.1 Terra");
  expect(modelNameOf("openai/gpt-6-luna")).toBe("GPT-6 Luna");
  expect(modelNameOf("gpt-4.1-2025-04-14")).toBe("GPT-4.1 (2025-04-14)");
  // The o-series keep OpenAI's own spelling.
  expect(modelNameOf("o3")).toBe("o3");
  expect(modelNameOf("o3-pro")).toBe("o3-pro");
  // A model the picker offers is named exactly as the picker names it.
  const catalogue = {
    provider: "openai",
    default: "gpt-6.1-terra",
    models: [{ id: "gpt-6.1-terra", label: "GPT-6.1 Terra (fast)" }],
  } as unknown as Parameters<typeof modelNameOf>[1];
  expect(modelNameOf("gpt-6.1-terra", catalogue)).toBe("GPT-6.1 Terra (fast)");
  expect(modelNameOf("openai/gpt-6.1-terra", catalogue)).toBe(
    "GPT-6.1 Terra (fast)",
  );
  // A gateway's own name is the one its operator chose.
  expect(modelNameOf("acme/fast-model")).toBe("acme/fast-model");
});

/*
 * A MODEL ITS PROVIDER RETIRED IS SAID AS RETIRED, BY NAME.
 * OpenAI shut down gpt-5, gpt-5-mini, gpt-5-nano, gpt-5-pro, o3 and o3-pro on 11 Dec 2026. The
 * server moves a run on one to the provider's named successor for the rest of the conversation, as
 * ChatGPT moves a retired model's conversations to its successor
 * (help.openai.com/en/articles/20001051), and says so with the same event, `category` "retired".
 * The note read "gpt-5-nano couldn't answer this, so gpt-6-luna answered instead.": raw ids, and a
 * refusal's words for a model that is gone.
 */
test("a run moved off a model its provider retired says so, naming both models as the picker does", async () => {
  const retired = (ids: { threadId: string; runId: string }) =>
    switchedRun(ids).map((event) =>
      event.type === EventType.CUSTOM
        ? ({
            ...event,
            value: {
              from: "gpt-5-nano",
              to: "gpt-6-luna",
              category: "retired",
              forConversation: true,
            },
          } as BaseEvent)
        : event,
    );
  const view = await openAndRun(new ScriptedBot(retired));
  const note = await waitFor(() =>
    view.getByRole("note", { name: "Note from OpenBot" }),
  );
  expect(note.getAttribute("data-row")).toBe("model-fallback");
  expect(note.textContent).toBe(
    "OpenAI retired GPT-5 Nano, so GPT-6 Luna answered instead. This conversation stays on GPT-6 Luna until you pick another model.",
  );
  const answer = await waitFor(() =>
    view.getByText("Here is the port check script."),
  );
  expect(
    note.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

/*
 * A MODEL AT CAPACITY IS SAID AS BUSY. Claude Code retries an overload, and after three in a row
 * switches to its fallback model for the rest of the turn "due to high demand"
 * (code.claude.com/docs/en/model-config, "Fallback model chains"). OpenBot's server does the same
 * for every Bot and says so with the same event, `category` "overloaded", after the countdowns of the
 * tries it made on the busy model. Sent here as any stock AG-UI agent would send it.
 */
test("a run moved off a busy model says so above the answer, after its retry countdowns", async () => {
  const busy = (ids: { threadId: string; runId: string }) => {
    const [started, , ...rest] = switchedRun(ids);
    const waits = [1, 2, 3].map(
      (attempt) =>
        ({
          type: EventType.CUSTOM,
          name: "openbot.reconnecting",
          value: { attempt, attempts: 10, retryInMs: 500 * 2 ** attempt },
        }) as unknown as BaseEvent,
    );
    return [
      started,
      ...waits,
      {
        type: EventType.CUSTOM,
        name: "openbot.model-fallback",
        value: {
          from: "claude-opus-5-5",
          to: "claude-sonnet-5-5",
          category: "overloaded",
        },
      } as unknown as BaseEvent,
      { type: EventType.CUSTOM, name: "openbot.reconnected", value: {} },
      ...rest,
    ] as BaseEvent[];
  };
  const view = await openAndRun(new ScriptedBot(busy));
  const note = await waitFor(() =>
    view.getByRole("note", { name: "Note from OpenBot" }),
  );
  expect(note.getAttribute("data-row")).toBe("model-fallback");
  expect(note.textContent).toBe(
    "Claude Opus 5.5 is in high demand right now, so Claude Sonnet 5.5 answered instead.",
  );
  const answer = await waitFor(() =>
    view.getByText("Here is the port check script."),
  );
  expect(
    note.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

test("a retired model whose id names no maker is still said as retired", () => {
  expect(
    modelFallbackLine({
      from: "acme/fast-model",
      to: "claude-opus-4-8",
      category: "retired",
    }),
  ).toBe(
    "acme/fast-model has been retired, so Claude Opus 4.8 answered instead.",
  );
  expect(
    modelFallbackLine({
      from: "claude-sonnet-4-5",
      to: "claude-sonnet-5",
      category: "retired",
    }),
  ).toBe(
    "Anthropic retired Claude Sonnet 4.5, so Claude Sonnet 5 answered instead.",
  );
});

/*
 * THE CONVERSATION STAYS ON THE FALLBACK, AS CLAUDE CODE'S SESSION DOES, AND THE NOTE SAYS SO ONCE.
 * "After a fallback, the session continues on the fallback model. To return to your original model,
 * run /model" (code.claude.com/docs/en/model-config#automatic-model-fallback). A server that keeps it
 * says `forConversation`; the note says until when, the picker is read again, and it shows the model
 * the next message runs on, so picking any other, the one that declined included, is a change.
 */
test("a switch that holds for the conversation says so once, tells the picker to read again, and the picker shows the fallback", async () => {
  const moved: unknown[] = [];
  function Staying({ agent }: { agent: ScriptedBot }) {
    const modelFallbacks = useModelFallbacks(agent, (fallback) =>
      moved.push(fallback),
    );
    const [messages, setMessages] = useState<Message[]>(() => [
      ...agent.messages,
    ]);
    useEffect(() => {
      const subscription = agent.subscribe({
        onMessagesChanged: ({ messages: now }) => setMessages([...now]),
      });
      return () => subscription.unsubscribe();
    }, [agent]);
    return (
      <ChatTranscript
        messages={messages}
        modelFallbacks={modelFallbacks}
        restoring={false}
      />
    );
  }
  const agent = new ScriptedBot((ids) =>
    switchedRun(ids).map((event) =>
      event.type === EventType.CUSTOM
        ? ({
            ...event,
            value: { ...FALLBACK, forConversation: true },
          } as BaseEvent)
        : event,
    ),
  );
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <Staying agent={agent} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  await act(async () => {
    await agent.runAgent().catch(() => undefined);
  });
  const note = await waitFor(() =>
    view.getByRole("note", { name: "Note from OpenBot" }),
  );
  expect(note.textContent).toBe(
    `${NOTE} This conversation stays on Claude Opus 4.8 until you pick another model.`,
  );
  expect(moved).toEqual([{ ...FALLBACK, forConversation: true }]);

  // What the server says the conversation runs on, as the picker shows it.
  const catalogue = {
    default: "claude-opus-5-5",
    models: [
      { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
      { id: "claude-opus-4-8", label: "Claude Opus 4.8" },
    ],
  } as unknown as Parameters<typeof onFallback>[1];
  const saved = { model: null, effort: null, fallback: FALLBACK };
  expect(onFallback(saved, catalogue)?.model).toBe("claude-opus-4-8");
  // Not offered here: shown as the pick was, never as a model the list doesn't have.
  expect(
    onFallback(
      { ...saved, fallback: { ...FALLBACK, to: "claude-opus-4-1" } },
      catalogue,
    )?.model,
  ).toBeNull();
  // An older server says nothing of it: the pick as it was.
  expect(
    onFallback({ model: null, effort: null }, catalogue)?.model,
  ).toBeNull();
});

test("a switch that doesn't name both models, or names one twice, is not one", () => {
  expect(readModelFallback({ from: "claude-opus-5-5" })).toBeNull();
  expect(
    readModelFallback({ from: "claude-opus-5-5", to: "claude-opus-5-5" }),
  ).toBeNull();
  expect(readModelFallback({ from: "a b", to: "c" })).toBeNull();
  expect(readModelFallback(FALLBACK)).toEqual(FALLBACK);
  expect(readModelFallback({ ...FALLBACK, category: "<script>" })).toEqual({
    from: FALLBACK.from,
    to: FALLBACK.to,
  });
});
