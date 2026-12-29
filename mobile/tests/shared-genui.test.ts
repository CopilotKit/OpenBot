/**
 * A BOT'S CARDS DRAW IN A SHARED CONVERSATION, AS THEY DO IN A CONVERSATION OF ONE.
 *
 * Sam asked "@General Assistant can you show me a pretty chart" in a shared conversation: the Bot's line showed a
 * "Used 1 tool" row and its words, and no chart. The server saved a shared line's tool steps as their names only, and
 * the phone drew every step as its line. A step now carries its call (id, arguments, answer), and the phone reads it as
 * the call it is, through the same reader a conversation of one draws from (src/gallery/drawn.ts `drawnCall`): read
 * back, and live from the run it follows (src/shared-conversation/run-reply.ts), with no jump between the two. A group's
 * reply saves its steps too, so its cards draw there as well.
 *
 * Each case below is a call from a built-in Bot and one from a stock AG-UI agent (an OpenAI-style call id, plain JSON,
 * a plain answer, no OpenBot metadata): a step is the same call whoever made it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ConversationMessage,
  ConversationStep,
} from "../src/api/generated/model";
import { answersIn, drawable } from "../src/gallery/drawn";
import { lineDraws, savedCards } from "../src/shared-conversation/line-draws";
import {
  applyRunEvent,
  EMPTY_REPLY,
  type RunEvent,
  type RunReply,
} from "../src/shared-conversation/run-reply";

const CHART = {
  basis: "given",
  title: "Revenue by team",
  points: [
    { label: "Sales", value: 120 },
    { label: "Engineering", value: 80 },
  ],
};
const CHART_JSON = JSON.stringify(CHART);
/** Where the first of the two deltas ends: its title whole, its points not yet begun. */
const SPLIT = CHART_JSON.indexOf('"points"');

/** A Bot's line in a shared conversation, as listConversationMessages answers it. */
const botLine = (
  id: string,
  steps: ConversationStep[],
  extra: Partial<ConversationMessage> = {},
): ConversationMessage => ({
  id,
  role: "bot",
  personId: "p_sam",
  botId: "b_general",
  text: "Here's your chart.",
  status: "completed",
  createdAt: "2026-12-16T17:00:00.000Z",
  askedBy: "p_sam",
  runId: `run_${id}`,
  steps,
  ...extra,
});

/** Who made the call: OpenBot's built-in Bot, or a stock AG-UI agent that knows nothing of OpenBot. */
const CALLERS = [
  { who: "a built-in Bot", id: "tc_builtin_1", result: "Shown." },
  { who: "a stock AG-UI agent", id: "call_9a8b7cX2", result: "" },
] as const;

describe("a shared line read back", () => {
  for (const caller of CALLERS)
    test(`draws a chart step from ${caller.who} as the chart, not as its line`, () => {
      const line = botLine(`m_${caller.id}`, [
        {
          name: "showBarChart",
          id: caller.id,
          arguments: CHART_JSON,
          result: caller.result,
        },
      ]);
      // The reader every conversation draws from: a step that is a gallery call is a component.
      expect(drawable(line)).toEqual([
        { toolCallId: caller.id, name: "showBarChart", arguments: CHART },
      ]);
      const draws = lineDraws(line, undefined);
      expect(draws.components.map((one) => one.name)).toEqual(["showBarChart"]);
      expect(draws.components[0]?.arguments).toEqual(CHART);
      expect(draws.steps).toEqual([]);
      expect(draws.arriving.size).toBe(0);
    });

  test("a step an older server saved, by its name alone, is still its line", () => {
    const line = botLine("m_old", [
      { name: "showBarChart" },
      { name: "web_search" },
    ]);
    expect(drawable(line)).toEqual([]);
    const draws = lineDraws(line, undefined);
    expect(draws.components).toEqual([]);
    expect(draws.steps.map((step) => step.name)).toEqual([
      "showBarChart",
      "web_search",
    ]);
  });

  test("a step cut for length is its line, never its card", () => {
    const line = botLine("m_cut", [
      {
        name: "showBarChart",
        id: "tc_cut",
        arguments: CHART_JSON.slice(0, 20),
        cut: true,
      },
    ]);
    expect(drawable(line)).toEqual([]);
    const draws = lineDraws(line, undefined);
    expect(draws.components).toEqual([]);
    expect(draws.steps.map((step) => step.name)).toEqual(["showBarChart"]);
  });

  test("a question the Bot asked draws with its answer; an app it couldn't use draws its card; anything else is a line", () => {
    const connect = `[connect-app]${JSON.stringify({ serverId: "composio-gmail", title: "Gmail", agentId: "b_general" })} Connect Gmail.`;
    const line = botLine("m_mixed", [
      {
        name: "web_search",
        id: "tc_search",
        arguments: '{"q":"x"}',
        result: "…",
      },
      {
        name: "askChoice",
        id: "tc_choice",
        arguments: JSON.stringify({ question: "Which?", options: ["A", "B"] }),
        result: JSON.stringify({ choice: "B" }),
      },
      {
        name: "show_app_access",
        id: "tc_app",
        arguments: "{}",
        result: connect,
      },
    ]);
    const draws = lineDraws(line, undefined);
    expect(draws.components.map((one) => one.name)).toEqual(["askChoice"]);
    expect(draws.answers.get("tc_choice")).toEqual({
      kind: "choice",
      choice: "B",
    });
    expect(draws.cards).toEqual([{ id: "tc_app", text: connect }]);
    expect(draws.steps.map((step) => step.name)).toEqual(["web_search"]);
    // A group's reply, which saves its steps the same way, draws the same through the conversation screen's readers.
    expect(savedCards(line)).toEqual(draws.cards);
    expect(answersIn([line]).get("tc_choice")).toEqual({
      kind: "choice",
      choice: "B",
    });
  });
});

/** The events of a run that draws a chart, its arguments in two deltas, as the gateway streams them. */
function chartRun(callId: string, ids: boolean): RunEvent[] {
  const events: Omit<RunEvent, "metadata">[] = [
    { type: "RUN_STARTED", runId: "run_live" },
    {
      type: "TOOL_CALL_START",
      toolCallId: callId,
      toolCallName: "showBarChart",
    },
    {
      type: "TOOL_CALL_ARGS",
      toolCallId: callId,
      delta: CHART_JSON.slice(0, SPLIT),
    },
    {
      type: "TOOL_CALL_ARGS",
      toolCallId: callId,
      delta: CHART_JSON.slice(SPLIT),
    },
    { type: "TOOL_CALL_END", toolCallId: callId },
    {
      type: "TOOL_CALL_RESULT",
      toolCallId: callId,
      messageId: "r1",
      content: "Shown.",
    },
    {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: "a1",
      delta: "Here's your chart.",
    },
    { type: "RUN_FINISHED", runId: "run_live" },
  ];
  // The gateway marks each event of a built-in Bot's run; a stock agent's arrive as the agent sent them.
  return events.map((event, at) =>
    ids ? { ...event, metadata: { cpki_event_id: `e${at}` } } : event,
  ) as RunEvent[];
}

describe("a shared line followed live", () => {
  for (const caller of CALLERS)
    test(`draws ${caller.who}'s chart as its arguments arrive, and the saved line takes its place with no jump`, () => {
      const events = chartRun(caller.id, caller.who === "a built-in Bot");
      const running = botLine(`m_live_${caller.id}`, [], {
        status: "running",
        text: "",
      });
      let reply: RunReply = EMPTY_REPLY;
      const fold = (from: number, to: number) => {
        for (const event of events.slice(from, to))
          reply = applyRunEvent(reply, event);
      };
      // Started, and half its arguments in: the chart is drawn from what has arrived, marked as arriving.
      fold(0, 3);
      let draws = lineDraws(running, reply);
      expect(draws.components.map((one) => one.name)).toEqual(["showBarChart"]);
      expect(draws.components[0]?.arguments.title).toBe("Revenue by team");
      expect(draws.arriving.has(caller.id)).toBe(true);
      expect(draws.steps).toEqual([]);
      // Whole, and answered.
      fold(3, 6);
      draws = lineDraws(running, reply);
      expect(draws.components[0]?.arguments).toEqual(CHART);
      expect(draws.arriving.size).toBe(0);
      const live = draws.components[0];
      // A join again replays the run from its start into a fresh fold: the same card. On a marked run, an event heard
      // twice on one connection counts once.
      const heard =
        caller.who === "a built-in Bot"
          ? [...events.slice(0, 4), ...events.slice(0, 6)]
          : events.slice(0, 6);
      let replay: RunReply = EMPTY_REPLY;
      for (const event of heard) replay = applyRunEvent(replay, event);
      expect(lineDraws(running, replay).components[0]).toBe(live);
      // The run ends and the line is read back with the step it saved: the same card, the same object.
      fold(6, events.length);
      expect(reply.ended).toBe("finished");
      const saved = botLine(running.id, [
        {
          name: "showBarChart",
          id: caller.id,
          arguments: CHART_JSON,
          result: "Shown.",
        },
      ]);
      const after = lineDraws(saved, reply);
      expect(after.components).toHaveLength(1);
      expect(after.components[0]).toBe(live);
      expect(after.steps).toEqual([]);
    });
});

test("the shared conversation draws a Bot line's cards through the gallery, as a conversation of one does", () => {
  const screen = readFileSync(
    join(
      import.meta.dir,
      "..",
      "src",
      "shared-conversation",
      "shared-conversation.tsx",
    ),
    "utf8",
  );
  expect(screen).toContain("lineDraws(line, reply)");
  expect(screen).toContain("<DrawnList");
  expect(screen).toContain("<StepCard");
});
