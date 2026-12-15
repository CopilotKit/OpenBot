/**
 * The server's room in front of every Bot, as this engine meets it over plain AG-UI.
 *
 * OpenBot's server makes room in what it sends every Bot by the one shared rule
 * (shared/context-room.ts), counted in the provider's own tokens, keeps the thread's room in its
 * database, and forwards each run what it applied (`forwardedProps.openbotContextRoom`). The engine:
 *  - sends a step's first try as it came, instead of clearing it again by its own count;
 *  - asks Anthropic for its own clearing only where the server stepped aside for it;
 *  - starts at the level the server kept for the turn after a refusal, and hands back a new level,
 *    and what its first model call came to, as a CUSTOM `openbot.context_room` event.
 * FOUND IN THE PARITY RUNS, 11 Dec 2026: the level lived in one engine copy's memory, so a step on
 * another copy was refused first again; and the engine cleared what the server had already made room
 * in, at other places, so the provider's cache broke twice as often.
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
import { forgetLearned } from "../../shared/learned-window.ts";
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
/**
 * A model on an OpenAI-compatible address, on Chat Completions, kept by that address's own rule
 * (Claude Code's). Not a GPT model: GPT keeps Codex's rule on every host (`family_room_rules`).
 */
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

test("A run the server made room for is sent as it came, and hands back what its first call came to", async () => {
  const provider = await fakeProvider(() => ({ text: "ok" }));
  try {
    const input = longThread();
    input.forwardedProps = forwarded(SLIM, OPENAI_MODEL);
    const result = await withEngine({ env: openAIEnv(provider.base) }, (base) =>
      run(base, input),
    );
    assert.equal(result.events.at(-1)!.type, "RUN_FINISHED");
    assert.equal(provider.requests.length, 1);
    const sent = sentResults(provider.requests[0]!.body);
    assert.equal(sent.size, RESULTS);
    for (let i = 0; i < RESULTS; i += 1)
      assert.equal(
        sent.get(`call_${i}`),
        resultBody(i),
        `call_${i} as it came`,
      );
    // The provider's own count of the first call, for the server to count the thread by, and the
    // largest request the turn has had taken, for a later refusal to clear just under.
    const [report, ...more] = reports(result.events);
    assert.equal(more.length, 0);
    assert.equal(report?.firstCallTokens, 3);
    assert.equal(report?.level?.stage, 0);
    assert.ok((report?.level?.accepted ?? 0) > 0);

    // The same thread with nothing forwarded: the engine makes room itself, here past its rule's hard
    // cap on a 133,000 window (every route compacts, so nothing is cleared below it).
    const own = await fakeProvider(() => ({ text: "ok" }));
    try {
      const alone = longThread();
      alone.forwardedProps = {
        openbotModel: OPENAI_MODEL,
        openbotContextWindow: 133_000,
      };
      await withEngine({ env: openAIEnv(own.base) }, (base) =>
        run(base, alone),
      );
      assert.ok(notesIn(own.requests[0]!.body) > 0);
    } finally {
      await own.close();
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
 * Every Claude route keeps Claude Code's rule (`room_rules.claude_code`): nothing cleared mid-run, so
 * Anthropic is never asked to clear, even by a forwarded room that says the server stepped aside for
 * it (a server from before the rule), and what the server sent goes as it came. The one edit sent is
 * Claude Code's: every earlier thought kept.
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

test("A refusal's level is handed back for the turn, and a run forwarded it starts there", async () => {
  const provider = await fakeProvider(behindWindow(40_000));
  try {
    await withEngine({ env: openAIEnv(provider.base) }, async (base) => {
      const first = longThread();
      first.threadId = "thread-level";
      first.forwardedProps = forwarded(SLIM, OPENAI_MODEL);
      const result = await run(base, first);
      assert.equal(result.events.at(-1)!.type, "RUN_FINISHED");
      assert.equal(provider.requests.length, 2, "refused once, then fitted");
      const level = reports(result.events).find(
        (report) => report?.level,
      )?.level;
      assert.ok(level && level.stage >= 1, JSON.stringify(level));
      assert.ok(level.trigger < 100_000);
      // What the refusal taught about the model's window is forgotten, so only the level is carried.
      forgetLearned();

      // The server keeps it with the turn (the person's latest message) and forwards it.
      const next = longThread(1);
      next.threadId = "thread-level";
      next.runId = "run-2";
      next.forwardedProps = forwarded(
        { held: { v: 1, cleared: [], level: { turn: "u2", ...level } } },
        OPENAI_MODEL,
      );
      const carried = await run(base, next);
      assert.equal(carried.events.at(-1)!.type, "RUN_FINISHED");
      assert.equal(provider.requests.length, 3, "not refused first");
      assert.ok(notesIn(provider.requests[2]!.body) > 0, "cleared harder");

      // A level kept for an earlier turn is not this one's: stage 0, as it came.
      forgetLearned();
      const newTurn = longThread(1);
      newTurn.runId = "run-3";
      newTurn.forwardedProps = forwarded(
        { held: { v: 1, cleared: [], level: { turn: "u1", ...level } } },
        OPENAI_MODEL,
      );
      await run(base, newTurn);
      assert.equal(notesIn(provider.requests[3]!.body), 0);
    });
  } finally {
    await provider.close();
  }
});
