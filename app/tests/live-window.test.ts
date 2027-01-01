import { afterEach, describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { withoutPartNote } from "@openbot/shared/read-result-part";
import { fillRunParts } from "@openbot/shared/run-parts";
import { QueryClient } from "@tanstack/react-query";
import {
  afterCutResults,
  CUT_MARK,
  forgetCutResults,
  hasSettled,
  holdLiveWindow,
  KEPT_WHOLE,
  SETTLE_FROM,
  settleBoundary,
  shortened,
  shortenOlderResults,
  wasCut,
  withSettled,
} from "@/lib/copilot/live-window";
import { forgetHeldRunParts, partsByReference } from "@/lib/copilot/run-parts";
import { deploymentKeys } from "@/lib/deployment/queries";
import { asText, refusalOf, toolResultFailed } from "@/lib/plugins/tool-result";

/**
 * THE LIVE WINDOW'S RULE, on a turn shaped as the soak's: a person's ask, then step after step (an
 * app's call and its long result, as the server stores a connector's, with OpenBot's part note), as
 * a conversation followed live holds them. What the browser test (`live-turn-memory.test.tsx`)
 * measures the page by.
 */
const GET = "mcp__fireflies__fireflies_get_transcript";
const WHERE = { threadId: "thread-1", agentId: "bot-1" };

/** A connector's result as the server stores it: its outcome line, the envelope, the part note. */
function connectorResult(step: number, chars = 18_000): string {
  const transcript =
    `[0001:00] Speaker 1: the plan for the quarter is to keep the forecast honest. `.repeat(
      Math.ceil(chars / 80),
    );
  return JSON.stringify(
    `Ran: read only, nothing was changed.\n<untrusted_data source="connector result">\n${transcript.slice(0, chars)}\n</untrusted_data>\n[OpenBot: this answer is 1,000,000 characters long. This is part ${step} of 56: read the next with read_result_part.]`,
  );
}

/** Step `at` of a turn: an app's call and its long result. */
function step(at: number, name = GET): Message[] {
  return [
    {
      id: `c${at}`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: `call_${at}`,
          type: "function",
          function: { name, arguments: '{"transcriptId":"MEETING1"}' },
        },
      ],
    },
    {
      id: `r${at}`,
      role: "tool",
      toolCallId: `call_${at}`,
      content: connectorResult(at),
    },
  ];
}

function turn(steps: number, name = GET): Message[] {
  const messages: Message[] = [
    { id: "ask", role: "user", content: "Read this week's meetings." },
  ];
  for (let at = 1; at <= steps; at += 1) messages.push(...step(at, name));
  return messages;
}

afterEach(() => {
  forgetCutResults();
  forgetHeldRunParts();
});

describe("the live window", () => {
  test("cuts the long results of all but the newest page, and keeps every message", () => {
    const messages = turn(300);
    const held = shortenOlderResults(messages, WHERE) ?? [];
    expect(held.map((one) => one.id)).toEqual(messages.map((one) => one.id));
    const size = (list: Message[]) => JSON.stringify(list).length;
    // The older 250 steps of 18,000 characters each, to under a tenth.
    expect(size(held.slice(0, -KEPT_WHOLE))).toBeLessThan(
      size(messages.slice(0, -KEPT_WHOLE)) / 10,
    );
    const newest = held.slice(-KEPT_WHOLE);
    expect(newest).toEqual(messages.slice(-KEPT_WHOLE));
    expect(wasCut("call_1")).toBe(true);
    expect(wasCut("call_300")).toBe(false);
    // Nothing more to cut until newer messages arrive.
    expect(shortenOlderResults(held, WHERE)).toBeNull();
  });

  test("a cut result still reads as its line reads it: its outcome, its words, its part", () => {
    const whole = connectorResult(7);
    const cut = shortened(whole) ?? "";
    expect(cut.length).toBeLessThan(whole.length / 10);
    const text = asText(cut);
    expect(text.startsWith("Ran: read only, nothing was changed.")).toBe(true);
    expect(text).toContain(CUT_MARK.trim());
    expect(withoutPartNote(text).part).toBe(7);
    expect(withoutPartNote(text).parts).toBe(56);
    expect(toolResultFailed(cut)).toBe(toolResultFailed(whole));
    expect(refusalOf(cut)).toBe(refusalOf(whole));
    // A short result is kept as it came.
    expect(shortened(connectorResult(1, 500))).toBeNull();
  });

  test("never cuts what the computer, a search, a subtask or a coding agent's look answered", () => {
    for (const name of [
      "computer_read",
      "browser_snapshot",
      "run_subagent",
      "mcp__exa__web_search_exa",
    ])
      expect(shortenOlderResults(turn(150, name), WHERE)).toBeNull();
  });

  test("never cuts what the person answered a question with, so its card still reads it", () => {
    const messages = turn(300, "askForm");
    expect(shortenOlderResults(messages, WHERE)).toBeNull();
  });

  test("a run from here starts after the last cut result, for the server to put the rest back", () => {
    const held = shortenOlderResults(turn(300), WHERE) ?? [];
    const from = afterCutResults(WHERE.threadId, held) ?? -1;
    expect(held[from - 1]?.id).toBe(`r${300 - KEPT_WHOLE / 2}`);
    expect(
      held.slice(from).every((one) => !wasCut(one.id) && one.role !== "user"),
    ).toBe(true);
    expect(afterCutResults("another-thread", held)).toBeUndefined();
  });

  test("a run sent from here carries no cut result, and the server hands the Bot every result whole", async () => {
    const stored = turn(300);
    const held = shortenOlderResults(stored, WHERE) ?? [];
    const asked: Message = { id: "next", role: "user", content: "And now?" };
    const queries = new QueryClient();
    queries.setQueryData(deploymentKeys.capabilities(), {
      runPartsByReference: true,
      runHistoryByReference: true,
    });
    let posted: Record<string, unknown> = {};
    const send = async (_url: string, init?: RequestInit) => {
      posted = JSON.parse(String(init?.body));
      return new Response("{}", { status: 200 });
    };
    await partsByReference(send, queries)("/api/copilotkit/agent/bot-1/run", {
      method: "POST",
      body: JSON.stringify({
        threadId: WHERE.threadId,
        runId: "run-1",
        messages: [...held, asked],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      }),
    });
    const carried = posted.messages as Message[];
    expect(
      carried.some(
        (one) =>
          wasCut(one.id) || String(one.content).includes(CUT_MARK.trim()),
      ),
    ).toBe(false);
    // OpenBot's server puts the stored conversation back in front, as it does for any run.
    const filled = await fillRunParts(posted, async () => undefined, {
      history: async (_thread, before) =>
        stored.slice(
          0,
          stored.findIndex((one) => one.id === before),
        ),
    });
    expect(filled.outcome).toBe("filled");
    if (filled.outcome !== "filled") return;
    expect(filled.body.messages).toEqual([...stored, asked]);
  });

  test("at an event, answers the SDK with the conversation cut, only where the server puts history back", () => {
    let onEvent:
      | ((params: {
          messages: Message[];
        }) => { messages: Message[] } | undefined)
      | undefined;
    const agent = {
      subscribe: (subscriber: { onEvent: typeof onEvent }) => {
        onEvent = subscriber.onEvent;
        return { unsubscribe: () => {} };
      },
    };
    let allowed = false;
    holdLiveWindow(agent as never, { allowed: () => allowed, ...WHERE });
    const messages = turn(120);
    expect(onEvent?.({ messages })).toBeUndefined();
    allowed = true;
    const answer = onEvent?.({ messages });
    expect(answer?.messages.length).toBe(messages.length);
    expect(JSON.stringify(answer?.messages).length).toBeLessThan(
      JSON.stringify(messages).length / 2,
    );
    expect(hasSettled(WHERE.threadId)).toBe(false);
  });

  test("a long turn's older steps settle off the agent: the agent keeps a page, and the screen draws every message", () => {
    let onEvent:
      | ((params: {
          messages: Message[];
        }) => { messages: Message[] } | undefined)
      | undefined;
    const agent = {
      subscribe: (subscriber: { onEvent: typeof onEvent }) => {
        onEvent = subscriber.onEvent;
        return { unsubscribe: () => {} };
      },
    };
    holdLiveWindow(agent as never, { allowed: () => true, ...WHERE });
    const messages = turn(SETTLE_FROM);
    const held = onEvent?.({ messages })?.messages ?? [];
    // The agent keeps the newest page, from the start of a step.
    expect(held.length).toBe(KEPT_WHOLE);
    expect(held[0]?.role).toBe("assistant");
    const drawn = withSettled(WHERE.threadId, held);
    expect(drawn.map((one) => one.id)).toEqual(messages.map((one) => one.id));
    // The same settled messages each time, so what is read of them is read once.
    expect(withSettled(WHERE.threadId, held)).toBe(drawn);
    // A history read that puts older messages back on the agent draws each once, as the agent has it.
    const again = [...messages.slice(-KEPT_WHOLE - 10)];
    expect(withSettled(WHERE.threadId, again).map((one) => one.id)).toEqual(
      messages.map((one) => one.id),
    );
    // As the turn goes on, what the agent holds stays a page or so, however long the turn.
    let holding = held;
    for (let at = SETTLE_FROM + 1; at <= SETTLE_FROM * 4; at += 1) {
      holding = [...holding, ...step(at)];
      holding = onEvent?.({ messages: holding })?.messages ?? holding;
      expect(holding.length).toBeLessThan(SETTLE_FROM);
    }
    expect(withSettled(WHERE.threadId, holding).length).toBe(
      1 + 2 * SETTLE_FROM * 4,
    );
  });

  test("a step still waiting on its answer stays on the agent", () => {
    const messages = turn(SETTLE_FROM);
    const waiting = messages.findIndex((one) => one.id === "r10");
    // The tenth step's answer has not come: the person is asked first.
    const held = messages.filter((_, at) => at !== waiting);
    expect(held[settleBoundary(held)]?.id).toBe("c10");
  });

  test("a run from the settled agent carries what it holds, and the server hands the Bot the whole conversation", async () => {
    let onEvent:
      | ((params: {
          messages: Message[];
        }) => { messages: Message[] } | undefined)
      | undefined;
    holdLiveWindow(
      {
        subscribe: (subscriber: { onEvent: typeof onEvent }) => {
          onEvent = subscriber.onEvent;
          return { unsubscribe: () => {} };
        },
      } as never,
      { allowed: () => true, ...WHERE },
    );
    const stored = turn(SETTLE_FROM);
    const held = onEvent?.({ messages: stored })?.messages ?? [];
    const asked: Message = { id: "next", role: "user", content: "And now?" };
    const queries = new QueryClient();
    queries.setQueryData(deploymentKeys.capabilities(), {
      runPartsByReference: true,
      runHistoryByReference: true,
    });
    let posted: Record<string, unknown> = {};
    const send = async (_url: string, init?: RequestInit) => {
      posted = JSON.parse(String(init?.body));
      return new Response("{}", { status: 200 });
    };
    await partsByReference(send, queries)("/api/copilotkit/agent/bot-1/run", {
      method: "POST",
      body: JSON.stringify({
        threadId: WHERE.threadId,
        runId: "run-1",
        messages: [...held, asked],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      }),
    });
    const filled = await fillRunParts(posted, async () => undefined, {
      history: async (_thread, before) =>
        stored.slice(
          0,
          stored.findIndex((one) => one.id === before),
        ),
    });
    expect(filled.outcome).toBe("filled");
    if (filled.outcome !== "filled") return;
    expect(filled.body.messages).toEqual([...stored, asked]);
  });
});
