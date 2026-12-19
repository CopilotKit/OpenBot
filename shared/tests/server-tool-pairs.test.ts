/**
 * The pair rule against what the providers actually answer. Each Anthropic layout below was sent by
 * hand to Anthropic's API on 12 Dec 2026 (claude-opus-5-5, tool search, a client tool beside it), and
 * `taken` is what it answered: 200, or the 400 the rule exists to prevent. The rule must call broken
 * exactly the layouts Anthropic refused, and leaving out the broken pair must give a layout it took.
 */
import { describe, expect, test } from "bun:test";
import {
  responsesSearchPairsBroken,
  serverToolPairsBroken,
  type WireMessage,
  withResponsesSearchPairsWhole,
  withServerToolPairsWhole,
} from "../server-tool-pairs";

const S = "srvtoolu_01ProbeAAAAAAAAAAAAAAAAA";
const user = {
  role: "user",
  content: "Plan, then tell me the weather in Lima.",
};
const use = {
  type: "server_tool_use",
  id: S,
  name: "tool_search_tool_bm25",
  input: { query: "weather" },
};
const result = {
  type: "tool_search_tool_result",
  tool_use_id: S,
  content: {
    type: "tool_search_tool_search_result",
    tool_references: [{ type: "tool_reference", tool_name: "get_weather" }],
  },
};
const plan = {
  type: "tool_use",
  id: "toolu_plan",
  name: "update_plan",
  input: {},
};
const weather = {
  type: "tool_use",
  id: "toolu_weather",
  name: "get_weather",
  input: {},
};
const planResult = {
  type: "tool_result",
  tool_use_id: "toolu_plan",
  content: "Plan saved.",
};
const weatherResult = {
  type: "tool_result",
  tool_use_id: "toolu_weather",
  content: "11C",
};
const A1 = { role: "assistant", content: [plan, use] };
const U2 = { role: "user", content: [planResult] };
const A3 = { role: "assistant", content: [result, weather] };
const U4 = { role: "user", content: [weatherResult] };

/** Each layout, and whether Anthropic took it (12 Dec 2026, by hand). */
const LAYOUTS: Record<string, { messages: WireMessage[]; taken: boolean }> = {
  "an open turn: the call, then the client results alone": {
    messages: [user, A1, U2],
    taken: true,
  },
  "the whole exchange in order": {
    messages: [user, A1, U2, A3, U4],
    taken: true,
  },
  "text after the client results": {
    messages: [
      user,
      A1,
      { role: "user", content: [planResult, { type: "text", text: "note" }] },
      A3,
      U4,
    ],
    taken: false,
  },
  "a system message after the client results": {
    messages: [user, A1, U2, { role: "system", content: "note" }, A3, U4],
    taken: true,
  },
  "a system message at the end": {
    messages: [user, A1, U2, A3, U4, { role: "system", content: "note" }],
    taken: true,
  },
  "both halves left out": {
    messages: [
      user,
      { role: "assistant", content: [plan] },
      U2,
      { role: "assistant", content: [weather] },
      U4,
    ],
    taken: true,
  },
  "the later result left out (staging, PX-57)": {
    messages: [user, A1, U2, { role: "assistant", content: [weather] }, U4],
    taken: false,
  },
  "the person's message joined to the client results": {
    messages: [
      user,
      A1,
      { role: "user", content: [planResult, { type: "text", text: "note" }] },
      A3,
      U4,
    ],
    taken: false,
  },
  "an open turn with text after the results": {
    messages: [
      user,
      A1,
      { role: "user", content: [planResult, { type: "text", text: "note" }] },
    ],
    taken: false,
  },
  "an open turn with a system message after": {
    messages: [user, A1, U2, { role: "system", content: "note" }],
    taken: true,
  },
  "whole in one turn": {
    messages: [
      user,
      { role: "assistant", content: [use, result, weather] },
      U4,
    ],
    taken: true,
  },
};

describe("Anthropic: a provider-run tool's call and its result", () => {
  for (const [name, { messages, taken }] of Object.entries(LAYOUTS))
    test(`${name}: ${taken ? "taken" : "refused"}`, () => {
      expect(serverToolPairsBroken(messages)).toEqual(taken ? [] : [S]);
      const whole = withServerToolPairsWhole(messages);
      // Left out whole, the layout is one Anthropic takes; a layout it took goes as it came.
      expect(serverToolPairsBroken(whole.messages)).toEqual([]);
      if (taken) expect(whole.messages).toBe(messages);
      else
        expect(JSON.stringify(whole.messages)).not.toMatch(
          /server_tool_use|tool_search_tool_result/,
        );
    });

  test("a result with no call before it is broken, and goes", () => {
    const messages = [
      user,
      { role: "assistant", content: [result, weather] },
      U4,
    ];
    expect(serverToolPairsBroken(messages)).toEqual([S]);
    expect(withServerToolPairsWhole(messages).messages[1]).toEqual({
      role: "assistant",
      content: [weather],
    });
  });

  test("a paused turn ending on a call not yet run is taken", () => {
    expect(
      serverToolPairsBroken([user, { role: "assistant", content: [use] }]),
    ).toEqual([]);
  });
});

describe("OpenAI Responses: a tool search's call and its output", () => {
  const call = {
    type: "tool_search_call",
    execution: "server",
    call_id: null,
    arguments: {},
  };
  const output = {
    type: "tool_search_output",
    execution: "server",
    call_id: null,
    tools: [],
  };
  const reasoning = { type: "reasoning", encrypted_content: "e" };
  const found = {
    type: "function_call",
    call_id: "call_1",
    name: "get_weather",
    arguments: "{}",
  };

  test("in order, a reasoning item between or not, is whole", () => {
    expect(
      responsesSearchPairsBroken([call, output, reasoning, found]),
    ).toEqual([]);
    expect(
      responsesSearchPairsBroken([call, reasoning, output, found]),
    ).toEqual([]);
  });

  test("a call with no output, or an output with no call, goes whole", () => {
    expect(responsesSearchPairsBroken([call, found])).toEqual([0]);
    expect(responsesSearchPairsBroken([output, found])).toEqual([0]);
    expect(
      withResponsesSearchPairsWhole([reasoning, call, found]).input,
    ).toEqual([reasoning, found]);
  });

  test("a client search pairs by call_id", () => {
    const own = { ...call, execution: "client", call_id: "ts_1" };
    const answer = { ...output, execution: "client", call_id: "ts_1" };
    expect(responsesSearchPairsBroken([own, found, answer])).toEqual([]);
    expect(responsesSearchPairsBroken([own, found])).toEqual([0]);
  });
});
