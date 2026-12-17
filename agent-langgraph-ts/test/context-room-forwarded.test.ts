/**
 * The host's room in front of every Bot, as this engine meets it over plain AG-UI.
 *
 * OpenBot's host makes room in what it sends every Bot by the one shared rule (shared/context-room.ts),
 * counted in the provider's own tokens, keeps the thread's room and the turn's level in its database,
 * and forwards each run what it applied (`forwardedProps.openbotContextRoom`). The engine makes no room
 * of its own (one home per job, harness round 15 Dec 2026):
 *  - every step is sent as it came, whatever was forwarded or not;
 *  - it never asks Anthropic for its clearing;
 *  - it hands back only what its first model call came to, as a CUSTOM `openbot.context_room` event,
 *    never a level: after a too-long refusal the run ends with the provider's words, and the host
 *    asks again, cleared harder, and keeps the turn's level itself;
 *  - where the host edited what it sent after a refusal (the turn's level forwarded), Claude's thinking
 *    goes with its binding control, as Anthropic says to send it on a changed prefix.
 *
 * Driven through the real AG-UI endpoint against providers that speak their real wire.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  anthropicClearing,
  CONTEXT_ROOM_EVENT,
  CONTEXT_ROOM_PROP,
  type ForwardedRoom,
  isRoomNote,
  readRoomReport,
} from "../../shared/context-room.ts";
import { MOST_TRIGGER_TOKENS } from "../../shared/context-window.ts";
import { routePolicy } from "../../shared/model-call-policy.ts";
import { fakeProvider, type Recorded, type Turn } from "./fake-provider.ts";
import { conversation, type Event, run, withEngine } from "./helpers.ts";
import { assertKeepsAllThinking } from "./kept-thinking.ts";

const RESULTS = 60;
const RESULT_CHARS = 8_000;
const LOOKUP = {
  name: "lookup",
  description: "Look something up.",
  parameters: { type: "object", properties: { q: { type: "string" } } },
};
/** A model on an OpenAI-compatible address, on Chat Completions, whose request these tests read. */
const OPENAI_MODEL = { model: "llama-4-maverick" };
const CLAUDE_MODEL = { model: "claude-sonnet-5-5" };

const resultBody = (i: number) =>
  `RESULT_${i}_START ${"lorem ipsum dolor sit amet ".repeat(400)}`.slice(
    0,
    RESULT_CHARS,
  );

/**
 * 60 earlier steps of one call each, 8,000 characters a result, past every trigger, then the
 * person's latest message `u2`; with `lastCalls` calls in a step after it, answered.
 */
function longThread(lastCalls = 0) {
  const messages: Record<string, unknown>[] = [
    { id: "u1", role: "user", content: "Start the long task." },
  ];
  const step = (id: string, calls: string[]) => {
    messages.push({
      id,
      role: "assistant",
      content: "",
      toolCalls: calls.map((call) => ({
        id: call,
        type: "function",
        function: { name: "lookup", arguments: JSON.stringify({ q: call }) },
      })),
    });
    for (const call of calls)
      messages.push({
        id: `t-${call}`,
        role: "tool",
        toolCallId: call,
        content: resultBody(Number(call.slice(5))),
      });
  };
  for (let i = 0; i < RESULTS; i += 1) step(`a${i}`, [`call_${i}`]);
  messages.push({ id: "u2", role: "user", content: "Keep going." });
  if (lastCalls > 0)
    step(
      "a-last",
      Array.from({ length: lastCalls }, (_, i) => `call_${RESULTS + i}`),
    );
  const base = conversation();
  return conversation({
    messages: [...(base.messages as unknown[]).slice(0, 2), ...messages],
    tools: [LOOKUP],
  });
}

const forwarded = (room: ForwardedRoom, model: unknown) => ({
  openbotModel: model,
  [CONTEXT_ROOM_PROP]: room,
});
const SLIM: ForwardedRoom = { held: { v: 1, cleared: [] } };
/** The turn's level after the host asked again cleared harder: this turn's, stage 2. */
const LEVEL = (turn: string): ForwardedRoom => ({
  held: {
    v: 1,
    cleared: [],
    level: { turn, stage: 2, trigger: 20_000, accepted: 0 },
  },
});

type Block = Record<string, unknown>;
/** The tool results a request carried, by call id, in either provider's shape. */
function sentResults(body: Record<string, unknown>): Map<string, string> {
  const out = new Map<string, string>();
  for (const message of body.messages as Block[]) {
    if (message.role === "tool")
      out.set(String(message.tool_call_id), String(message.content));
    for (const block of Array.isArray(message.content)
      ? (message.content as Block[])
      : [])
      if (block.type === "tool_result")
        out.set(
          String(block.tool_use_id),
          typeof block.content === "string"
            ? block.content
            : (block.content as Block[]).map((part) => part.text).join(""),
        );
  }
  return out;
}
const notesIn = (body: Record<string, unknown>) =>
  [...sentResults(body).values()].filter(isRoomNote).length;

/** Every result of the thread, whole and as it came. */
function assertSentAsItCame(request: Recorded, name: string) {
  const sent = sentResults(request.body);
  assert.equal(sent.size, RESULTS, `${name}: every result`);
  for (let i = 0; i < RESULTS; i += 1)
    assert.equal(
      sent.get(`call_${i}`),
      resultBody(i),
      `${name}: call_${i} as it came`,
    );
  assert.equal(notesIn(request.body), 0, `${name}: no note of a cut`);
}

const reports = (events: Event[]) =>
  events
    .filter(
      (event) => event.type === "CUSTOM" && event.name === CONTEXT_ROOM_EVENT,
    )
    .map((event) => readRoomReport(event.value));

const openAIEnv = (base: string) => ({
  BOT_PROVIDER: "openai",
  OPENAI_API_KEY: "sk-test",
  OPENAI_BASE_URL: `${base}/v1`,
});
const anthropicEnv = (base: string) => ({
  BOT_PROVIDER: "anthropic",
  ANTHROPIC_API_KEY: "sk-ant-test",
  ANTHROPIC_BASE_URL: base,
});

/*
 * ONE HOME FOR CLEARING. FOUND ON THE RECORDED LONG RUN (harness round, 15 Dec 2026): after a
 * refusal the host asked again cleared harder, and this engine cleared that request again by its own
 * count (its stage-1 clearing), so one request was cut by two layers. GE52's 897,000-token request
 * came from the same class: two layers acting on one request. Now the engine sends what it is sent.
 */
test("Whatever the host forwarded, or nothing, a step is sent as it came, and hands back only what its first call came to", async () => {
  const provider = await fakeProvider(() => ({ text: "ok" }));
  try {
    const runs: [string, Record<string, unknown>][] = [
      ["a slim room", forwarded(SLIM, OPENAI_MODEL)],
      [
        "nothing forwarded, past every trigger of a 133,000 window",
        { openbotModel: OPENAI_MODEL, openbotContextWindow: 133_000 },
      ],
      [
        "this turn's level after a refusal",
        forwarded(LEVEL("u2"), OPENAI_MODEL),
      ],
    ];
    const handedBack: Event[][] = [];
    await withEngine({ env: openAIEnv(provider.base) }, async (base) => {
      for (const [, props] of runs) {
        const input = longThread();
        input.forwardedProps = props;
        const result = await run(base, input);
        assert.equal(result.events.at(-1)!.type, "RUN_FINISHED");
        handedBack.push(result.events);
      }
    });
    assert.equal(provider.requests.length, runs.length);
    for (const [index, [name]] of runs.entries()) {
      assertSentAsItCame(provider.requests[index]!, name);
      // The provider's own count of the first call, for the host to count the thread by; no level.
      const [report, ...more] = reports(handedBack[index]!);
      assert.equal(more.length, 0, name);
      assert.equal(report?.firstCallTokens, 3, name);
      assert.equal(report?.level, undefined, name);
    }
  } finally {
    await provider.close();
  }
});

/*
 * THE COUNT HANDED BACK IS ONE READING OF THE CONVERSATION. FOUND ON STAGING (candidate-20261213-123,
 * Claude plan): a call on which Anthropic's tool search ran was sampled once per search and its usage
 * summed them, so calls of about 100,000 tokens were counted at 250,000-406,000 and the room in front
 * of the Bot cleared on it. Checked live: three searches said 6,708 on `message_start` and 14,025 on
 * `message_delta`. Claude Code reads one sampling's count; so does the model gateway.
 */
test("Claude: what the first call came to is one reading of the conversation, never a tool search's summed count", async () => {
  const turns: Turn[] = [
    // Three of Anthropic's own tool searches: one sampling's 6,708, summed to 14,025.
    {
      text: "ok",
      serverSearches: 3,
      usage: {
        start: { input_tokens: 6_708, output_tokens: 0 },
        delta: { input_tokens: 14_025, output_tokens: 40 },
      },
    },
    // The same, where the answer lists its samplings: the last `message` one is the conversation.
    {
      text: "ok",
      serverSearches: 3,
      usage: {
        start: { input_tokens: 6_708, output_tokens: 0 },
        delta: {
          input_tokens: 14_025,
          output_tokens: 40,
          iterations: [
            {
              type: "message",
              input_tokens: 2_000,
              cache_read_input_tokens: 4_708,
              output_tokens: 10,
            },
            {
              type: "message",
              input_tokens: 2_100,
              cache_read_input_tokens: 4_708,
              output_tokens: 10,
            },
            {
              type: "message",
              input_tokens: 2_301,
              cache_read_input_tokens: 4_708,
              output_tokens: 20,
            },
          ],
        },
      },
    },
    // No tool ran on Anthropic's side: one sampling, its count stands.
    {
      text: "ok",
      usage: {
        start: { input_tokens: 6_708, output_tokens: 0 },
        delta: { output_tokens: 40 },
      },
    },
  ];
  const provider = await fakeProvider(
    (_request, index) => turns[index] ?? { text: "ok" },
  );
  try {
    const counted: (number | undefined)[] = [];
    await withEngine({ env: anthropicEnv(provider.base) }, async (base) => {
      for (let n = 0; n < turns.length; n += 1) {
        const input = longThread();
        input.forwardedProps = forwarded(SLIM, CLAUDE_MODEL);
        const result = await run(base, input);
        assert.equal(result.events.at(-1)!.type, "RUN_FINISHED");
        counted.push(reports(result.events)[0]?.firstCallTokens);
      }
    });
    assert.deepEqual(counted, [undefined, 2_301 + 4_708, 6_708]);
  } finally {
    await provider.close();
  }
});

/*
 * Never Anthropic's clearing, on any route: Claude Code sends none, and clearing is the host's. Not
 * even where a forwarded room says the server stepped aside for it (a server from before the rule).
 * The one edit sent is Claude Code's: every earlier thought kept.
 */
test("Claude: never Anthropic's clearing, even where a forwarded room says the server stepped aside for it", async () => {
  const provider = await fakeProvider(() => ({ text: "ok" }));
  try {
    const env = anthropicEnv(provider.base);
    await withEngine({ env }, async (base) => {
      const madeRoom = longThread(6);
      madeRoom.forwardedProps = forwarded(SLIM, CLAUDE_MODEL);
      await run(base, madeRoom);
      const asideFor = longThread(6);
      asideFor.forwardedProps = forwarded(
        { ...SLIM, native: "clearing" },
        CLAUDE_MODEL,
      );
      await run(base, asideFor);
    });
    for (const [name, request] of [
      ["made room", provider.requests[0]],
      ["stepped aside", provider.requests[1]],
    ] as const) {
      // Claude Code's one edit, keeping every earlier thought; never a clearing.
      assertKeepsAllThinking(request!, name);
      assert.equal(notesIn(request!.body), 0, `${name}: sent as it came`);
    }
    assert.equal(provider.requests.length, 2);
    // What the table would have Anthropic clear by on this route: nothing.
    assert.equal(
      anthropicClearing(routePolicy("anthropic-api"), MOST_TRIGGER_TOKENS, 6),
      undefined,
    );
  } finally {
    await provider.close();
  }
});

/*
 * WHERE THE HOST EDITED WHAT IT SENT, CLAUDE'S THINKING GOES WITH ITS BINDING CONTROL. A harder try
 * after a refusal is not what an earlier request was sent, so a thinking block's prefix changed:
 * Anthropic says to send `drop_block` on it (platform.claude.com/docs/en/build-with-claude/
 * preserved-thinking/prefix-checks). The host forwards the turn's level; the cleared results it no
 * longer lists (`forwardedRoom` slims them), so the level is what says so. A level kept for an
 * earlier turn is not this one's.
 */
test("Claude: a forwarded level for this turn sends the thinking binding control; a slim room or an earlier turn's level sends none", async () => {
  const provider = await fakeProvider(() => ({ text: "ok" }));
  try {
    const runs: [string, ForwardedRoom, boolean][] = [
      ["a slim room", SLIM, false],
      ["this turn's level", LEVEL("u2"), true],
      ["an earlier turn's level", LEVEL("u1"), false],
    ];
    await withEngine({ env: anthropicEnv(provider.base) }, async (base) => {
      for (const [index, [, room]] of runs.entries()) {
        const input = longThread();
        input.threadId = `thread-binding-${index}`;
        input.forwardedProps = forwarded(room, { model: "claude-opus-5-5" });
        const result = await run(base, input);
        assert.equal(result.events.at(-1)!.type, "RUN_FINISHED");
      }
    });
    for (const [index, [name, , bound]] of runs.entries()) {
      const thinking = provider.requests[index]!.body.thinking as
        | { block_binding?: unknown }
        | undefined;
      assert.equal(thinking?.block_binding !== undefined, bound, name);
    }
  } finally {
    await provider.close();
  }
});

/** A provider behind a window: over it (three characters a token), OpenAI's refusal. */
function behindWindow(window: number) {
  return (request: Recorded): Turn => {
    const tokens = Math.ceil(JSON.stringify(request.body).length / 3);
    return tokens > window
      ? {
          status: 400,
          body: {
            error: {
              message: `This model's maximum context length is ${window} tokens. However, your messages resulted in ${tokens} tokens. Please reduce the length of the messages.`,
              type: "invalid_request_error",
              param: "messages",
              code: "context_length_exceeded",
            },
          },
        }
      : { text: "ok" };
  };
}

/*
 * ONE HOME FOR THE HARDER TRIES. A too-long refusal the answer's budget can't help ends the run at once
 * with the provider's words and status, as a stock AG-UI Bot's run does, so the host reads it, asks
 * again cleared harder and keeps the turn's level. The engine asks once, cuts nothing and hands back
 * no level of its own.
 */
test("A too-long refusal ends the run with the provider's words, asked once, nothing cut here and no level handed back", async () => {
  const provider = await fakeProvider(behindWindow(40_000));
  try {
    const input = longThread();
    input.forwardedProps = forwarded(SLIM, OPENAI_MODEL);
    const result = await withEngine({ env: openAIEnv(provider.base) }, (base) =>
      run(base, input),
    );
    const end = result.events.at(-1)!;
    assert.equal(end.type, "RUN_ERROR");
    assert.equal(end.code, "OPENBOT_MODEL_REFUSED");
    assert.match(
      String(end.message),
      /^Error code: 400 - This model's maximum context length is 40000 tokens\. However, your messages resulted in \d+ tokens/,
    );
    assert.equal(provider.requests.length, 1, "asked once");
    assertSentAsItCame(provider.requests[0]!, "the refused request");
    assert.ok(
      reports(result.events).every((report) => report?.level === undefined),
      "no level of its own",
    );
  } finally {
    await provider.close();
  }
});
