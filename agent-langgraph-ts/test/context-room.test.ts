/**
 * A long conversation keeps going past the model's window.
 *
 * A Bot on a long task stopped after a few hundred steps when its thread, nearly all of it old tool
 * output, grew past the model's window and the provider refused it as too long. These runs drive the
 * real AG-UI endpoint against a provider that speaks its real protocol behind a window: any request
 * over it gets that provider's exact refusal body. Anthropic's side also does what Anthropic does
 * when a request carries context editing and its beta: it clears old tool results before counting.
 *
 * The thread: 60 earlier tool calls, each with an 8,000-character result, then the person's latest
 * message. About 160,000 tokens as the fake counts them, so every window below refuses it whole.
 *
 * The rule is the one every engine keeps (shared/context-room.ts), with the provider table's numbers
 * (`context_room` in shared/model-call-policy.json): a cleared result is the shared preview note, and
 * Anthropic's clearing carries the table's keep and least clearing. The tests read both from there,
 * so a change to the table is a change to what they expect.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { anthropicClearing, previewNote } from "../../shared/context-room.ts";
import {
  SUMMARY_CARRY_ON,
  SUMMARY_INSTRUCTIONS,
  SUMMARY_NOTE_START,
} from "../../shared/context-summary.ts";
import { CONTEXT_ROOM, routePolicy } from "../../shared/model-call-policy.ts";
import { roomFor } from "../src/context-room.ts";
import { modelMessages } from "../src/history.ts";
import { fakeProvider, type Recorded, type Turn } from "./fake-provider.ts";
import {
  conversation,
  type Event,
  run,
  threadAfter,
  types,
  withEngine,
} from "./helpers.ts";
import { assertKeepsAllThinking } from "./kept-thinking.ts";

const RESULTS = 60;
const RESULT_CHARS = 8_000;
const KEEP = CONTEXT_ROOM.keep_recent_results;
/**
 * Anthropic's clearing as the table's numbers give it on a Claude row that clears (`room_rule:
 * "clear"`): what a proxy is checked for and the fake provider applies. Every Claude route in the
 * table keeps Claude Code's rule instead, and is sent none.
 */
const anthropic = routePolicy("anthropic-api");
const clearingFor = (trigger: number, latestStepResults = 1) =>
  anthropicClearing(
    { ...anthropic, context: { ...anthropic.context, room_rule: "clear" } },
    trigger,
    latestStepResults,
  )!;
const CONTEXT_EDITING_BETA = clearingFor(100_000).beta;
const CONTEXT_EDITING = clearingFor(100_000).contextManagement;
/** The shared note result `i` is sent as once cleared, word for word. */
const cleared = (id: string) => {
  const i = Number(/^call_(\d+)$/.exec(id)?.[1]);
  return previewNote({ callId: id, tool: toolOf(i), text: resultBody(i) });
};
/**
 * The providers' own refusals, word for word, with the numbers a real provider puts in them: its
 * window, and what it counted the request at. The engine reads both (shared/context-overflow.ts).
 */
type Refusal = (window: number, tokens: number) => Turn;
const ANTHROPIC_TOO_LONG: Refusal = (window, tokens) => ({
  status: 400,
  body: {
    type: "error",
    error: {
      type: "invalid_request_error",
      message: `prompt is too long: ${tokens} tokens > ${window} maximum`,
    },
  },
});
const OPENAI_TOO_LONG: Refusal = (window, tokens) => ({
  status: 400,
  body: {
    error: {
      message: `This model's maximum context length is ${window} tokens. However, your messages resulted in ${tokens} tokens. Please reduce the length of the messages.`,
      type: "invalid_request_error",
      param: "messages",
      code: "context_length_exceeded",
    },
  },
});
/** A proxy in front of Claude that passes the Messages API but not context editing. */
const PROXY_REFUSES_EDITING: Turn = {
  status: 400,
  body: {
    type: "error",
    error: {
      type: "invalid_request_error",
      message: "context_management: Extra inputs are not permitted",
    },
  },
};

const LOOKUP = {
  name: "lookup",
  description: "Look something up.",
  parameters: { type: "object", properties: { q: { type: "string" } } },
};

/** Result `i`: its own marker, every seventh one about a quarterly zebra, padded to 8,000. */
function resultBody(i: number): string {
  const head = `RESULT_${i}_START ${i % 7 === 0 ? "Quarterly zebra census. " : ""}`;
  return (head + "lorem ipsum dolor sit amet ".repeat(400)).slice(
    0,
    RESULT_CHARS,
  );
}

/**
 * The two oldest calls are `search_tools`: cleared like any other where their answer names no tools
 * found, as here, and Anthropic is told never to clear them.
 */
const toolOf = (i: number) => (i < 2 ? "search_tools" : "lookup");

function longThread(
  latest = "Keep going LATEST_MARKER",
  earlier?: string,
  results = RESULTS,
) {
  const messages: Record<string, unknown>[] = [
    {
      id: "u1",
      role: "user",
      content: earlier ?? "Start the long task FIRST_USER_MARKER",
    },
  ];
  for (let i = 0; i < results; i += 1) {
    messages.push({
      id: `a${i}`,
      role: "assistant",
      content: i === 0 ? "On it. BOT_WORDS_MARKER" : "",
      toolCalls: [
        {
          id: `call_${i}`,
          type: "function",
          function: {
            name: toolOf(i),
            arguments: JSON.stringify({ q: `page ${i}` }),
          },
        },
      ],
    });
    messages.push({
      id: `t${i}`,
      role: "tool",
      toolCallId: `call_${i}`,
      content: resultBody(i),
    });
  }
  messages.push({ id: "u2", role: "user", content: latest });
  const base = conversation();
  return conversation({
    messages: [...(base.messages as unknown[]).slice(0, 2), ...messages],
    tools: [LOOKUP],
  });
}

/** Tokens as the fake provider counts them: three characters each, over the whole body. */
const fakeTokens = (body: unknown) =>
  Math.ceil(JSON.stringify(body).length / 3);

type Block = Record<string, unknown>;
const blocks = (message: Block): Block[] =>
  Array.isArray(message.content) ? (message.content as Block[]) : [];

/**
 * What Anthropic counts when a request carries context editing and its beta: past the trigger,
 * every tool result but the last `keep` cleared, never an excluded tool's, and only if that frees
 * `clear_at_least`.
 */
function afterAnthropicEditing(request: Recorded): Record<string, unknown> {
  const body = request.body;
  // The tool-result clearing among the edits; `clear_thinking` keep "all" clears nothing.
  const edit = (
    body.context_management as typeof CONTEXT_EDITING | undefined
  )?.edits?.find((each) => each.type === "clear_tool_uses_20250919");
  const beta = String(request.headers["anthropic-beta"] ?? "");
  if (!edit || !beta.includes(CONTEXT_EDITING_BETA)) return body;
  if (fakeTokens(body) <= edit.trigger.value) return body;
  const copy = structuredClone(body);
  const messages = copy.messages as Block[];
  const names = new Map<string, string>();
  for (const message of messages)
    for (const block of blocks(message))
      if (block.type === "tool_use")
        names.set(String(block.id), String(block.name));
  const results = messages.flatMap((message) =>
    blocks(message).filter((block) => block.type === "tool_result"),
  );
  for (const block of results.slice(
    0,
    Math.max(0, results.length - edit.keep.value),
  ))
    if (
      !edit.exclude_tools.includes(names.get(String(block.tool_use_id)) ?? "")
    )
      block.content = "[cleared]";
  if (fakeTokens(body) - fakeTokens(copy) < (edit.clear_at_least?.value ?? 0))
    return body;
  return copy;
}

/**
 * A provider behind a window of `window` tokens: over it, the refusal; under it, `script` with how
 * many requests it has answered so far.
 */
function behindWindow(
  window: number,
  refusal: Refusal,
  script: (request: Recorded, answered: number) => Turn,
  before?: (request: Recorded) => Turn | undefined,
) {
  let answered = 0;
  return (request: Recorded): Turn => {
    const early = before?.(request);
    if (early) return early;
    const counted = request.path.endsWith("/messages")
      ? afterAnthropicEditing(request)
      : request.body;
    const tokens = fakeTokens(counted);
    if (tokens > window) return refusal(window, tokens);
    return script(request, answered++);
  };
}

/** The tool results a request carried, by call id, in either provider's shape. */
function sentResults(body: Record<string, unknown>): Map<string, string> {
  const out = new Map<string, string>();
  for (const message of body.messages as Block[]) {
    if (message.role === "tool")
      out.set(String(message.tool_call_id), String(message.content));
    for (const block of blocks(message))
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

/** The call ids a request carried, in either provider's shape. */
function sentCalls(body: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const message of body.messages as Block[]) {
    for (const call of (message.tool_calls as Block[] | undefined) ?? [])
      out.push(String(call.id));
    for (const block of blocks(message))
      if (block.type === "tool_use") out.push(String(block.id));
  }
  return out;
}

/** How many of the results went whole, and the ids of those that went as a cleared note. */
function shape(body: Record<string, unknown>) {
  const results = sentResults(body);
  const whole: string[] = [];
  const notes: string[] = [];
  for (const [id, content] of results) {
    const marker = /^RESULT_(\d+)_START/.exec(content);
    if (content === cleared(id)) notes.push(id);
    else if (marker) {
      assert.equal(content, resultBody(Number(marker[1])), `${id} is whole`);
      whole.push(id);
    }
  }
  return { results, whole, notes };
}

const runEnd = (events: Event[]) =>
  events.filter((event) => event.type.startsWith("RUN_")).at(-1)!;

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
/**
 * On Chat Completions, whose request these tests read: a model on an OpenAI-compatible address,
 * kept by that address's own rule (Claude Code's). Not a GPT model: GPT keeps Codex's rule on every
 * host (`family_room_rules`), which {@link GPT_MODEL}'s test holds.
 */
const OPENAI_MODEL = { model: "llama-4-maverick" };
const GPT_MODEL = { model: "gpt-5.2" };
const CLAUDE_MODEL = { model: "claude-sonnet-5-5" };
/**
 * A 133,000 window the server names for the run, so it clears from 100,000 (`clearTriggerFor`), the
 * point these tests are written to. Without it each model takes its real window from the shared table
 * (272,000 and 1,000,000) and clears from 150,000.
 */
const WINDOW = { openbotContextWindow: 133_000 };

const lookupOnce = (_: Recorded, answered: number): Turn =>
  answered === 0
    ? { calls: [{ id: "call_new", name: "lookup", args: { q: "next page" } }] }
    : { text: "Done. FINAL_WORDS" };

/**
 * The run OpenBot sends after answering `call_new`, which the first run handed back: the same
 * thread with that call and `result` after it.
 */
function continued(
  input: Record<string, unknown>,
  result: string,
): Record<string, unknown> {
  return {
    ...input,
    runId: "run-2",
    messages: [
      ...(input.messages as unknown[]),
      {
        id: "a-new",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call_new",
            type: "function",
            function: {
              name: "lookup",
              arguments: JSON.stringify({ q: "next page" }),
            },
          },
        ],
      },
      { id: "t-new", role: "tool", toolCallId: "call_new", content: result },
    ],
  };
}

/** A step, then the run that carries it on with `result`, on one engine. */
async function stepAndContinue(
  env: Record<string, string>,
  input: Record<string, unknown>,
  result: string,
) {
  return withEngine({ env }, async (base) => {
    const first = await run(base, input);
    assert.equal(runEnd(first.events).type, "RUN_FINISHED");
    const second = await run(base, continued(input, result));
    assert.equal(runEnd(second.events).type, "RUN_FINISHED");
    return { first, second };
  });
}

test("OpenAI: a conversation past the model's window keeps going, old results cleared from what is sent", async () => {
  const provider = await fakeProvider(
    behindWindow(128_000, OPENAI_TOO_LONG, lookupOnce),
  );
  try {
    const env = openAIEnv(provider.base);
    const input = longThread();
    input.forwardedProps = { openbotModel: OPENAI_MODEL, ...WINDOW };
    // A short new result, so the step after does not pass the trigger again.
    const { first: result } = await stepAndContinue(
      env,
      input,
      "NEW_SHORT_RESULT",
    );
    assert.equal(provider.requests.length, 2, "no request was refused");

    const first = provider.requests[0]!.body;
    const { whole, notes } = shape(first);
    // The oldest results are the shared notes, word for word, cleared in a stretch each time the
    // thread passed the trigger as it grew (context-room.ts, `replayedRoom`); everything since the
    // last clearing is whole, the newest of them always.
    assert.ok(notes.length > 0, "old results cleared");
    assert.deepEqual(
      notes,
      Array.from({ length: notes.length }, (_, i) => `call_${i}`),
      "the oldest, in order",
    );
    assert.deepEqual(
      whole,
      Array.from(
        { length: RESULTS - notes.length },
        (_, i) => `call_${notes.length + i}`,
      ),
    );
    assert.ok(whole.length >= KEEP);
    // Every call still has its result, so no provider sees an orphan.
    assert.deepEqual(
      [...sentResults(first).keys()].sort(),
      sentCalls(first).sort(),
    );
    // The system prompt, the person's messages and the Bot's words all went.
    const sent = JSON.stringify(first);
    for (const marker of [
      "STANDING_ROLE_MARKER",
      "GRANTED_TOOLS_MARKER",
      "FIRST_USER_MARKER",
      "BOT_WORDS_MARKER",
      "LATEST_MARKER",
    ])
      assert.ok(sent.includes(marker), `${marker} reached the model`);
    assert.equal(
      (first.messages as Block[])[0]!.role === "system" ||
        (first.messages as Block[])[0]!.role === "developer",
      true,
    );

    // The next step, in the run that carries the turn on, holds the boundary: the same notes, so the
    // prefix the provider cached is unchanged, and the new result whole.
    const secondBody = provider.requests[1]!.body;
    const second = shape(secondBody);
    assert.equal(second.results.get("call_new"), "NEW_SHORT_RESULT");
    assert.deepEqual(second.notes, notes);
    assert.deepEqual(second.whole, whole);
    const before = first.messages as Block[];
    assert.deepEqual(
      (secondBody.messages as Block[]).slice(0, before.length),
      before,
      "what the step before sent starts this one, word for word",
    );

    // Only what was sent was cut: the thread the caller holds after the run is whole.
    const stored = (
      (await threadAfter(input, result.events)) as unknown as Block[]
    ).filter((message) => message.role === "tool");
    assert.equal(stored.length, RESULTS);
    for (let i = 0; i < RESULTS; i += 1)
      assert.equal(stored[i]!.content, resultBody(i));
  } finally {
    await provider.close();
  }
});

/*
 * Every Claude route keeps Claude Code's rule (`room_rules.claude_code`): nothing cleared mid-run
 * below its compaction point (here the 133,000 window less 33,000), and Anthropic is never asked to
 * clear. The one context edit every request carries is Claude Code's: every earlier thought kept.
 */
test("Claude: no request asks Anthropic to clear, each carries only Claude Code's kept-thinking edit, and below Claude Code's compaction point the whole history goes, uncleared", async () => {
  const provider = await fakeProvider(
    behindWindow(128_000, ANTHROPIC_TOO_LONG, lookupOnce),
  );
  try {
    const env = anthropicEnv(provider.base);
    // 25 results: about 80,000 tokens at Anthropic's ratio, under the compaction point.
    const below = 25;
    const input = longThread(undefined, undefined, below);
    input.forwardedProps = { openbotModel: CLAUDE_MODEL, ...WINDOW };
    await stepAndContinue(env, input, "a short result");
    assert.equal(provider.requests.length, 2, "no request was refused");
    for (const request of provider.requests) {
      assert.equal(request.path, "/v1/messages");
      assertKeepsAllThinking(request);
      const { whole, notes } = shape(request.body);
      assert.equal(whole.length, below, "the whole history, uncleared");
      assert.equal(notes.length, 0);
    }
  } finally {
    await provider.close();
  }
});

/*
 * PAST THE HARD CAP WITH NOTHING COMPACTING, THE ROOM TAKES OVER BEFORE THE WINDOW. On a Claude route
 * Anthropic is never asked to clear (Claude Code's rule), and on a key of its own nothing compacts in
 * front of the engine, so past the rule's hard cap the room clears here, as its last resort, and no
 * request is refused. Before the rule, the same held where Anthropic's clearing couldn't keep up: A thread whose old
 * room is helpers' answers (`run_subagent`, which Anthropic is told never to clear) and a few reads it
 * keeps as the newest: Anthropic has less than its clear_at_least to clear, so it clears nothing, and
 * the request went to the window whole, was refused, and was only then cleared harder. FOUND AFTER
 * THE CLEAR_AT_LEAST CHANGE (s7-room-quality). Past the shared ceiling (`nativeCeiling`) the room
 * clears here, the helpers' answers oldest first, and no request is refused.
 */
test("Claude: past the hard cap with nothing compacting, the room clears before the window and nothing is refused", async () => {
  const provider = await fakeProvider(
    behindWindow(128_000, ANTHROPIC_TOO_LONG, lookupOnce),
  );
  try {
    const helpers = 22;
    const messages: Record<string, unknown>[] = [
      {
        id: "u1",
        role: "user",
        content: "Start the long task FIRST_USER_MARKER",
      },
    ];
    for (let i = 0; i < helpers + 4; i += 1) {
      const helper = i < helpers;
      messages.push(
        {
          id: `a${i}`,
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: `call_${i}`,
              type: "function",
              function: {
                name: helper ? "run_subagent" : "lookup",
                arguments: JSON.stringify({ q: `part ${i}` }),
              },
            },
          ],
        },
        {
          id: `t${i}`,
          role: "tool",
          toolCallId: `call_${i}`,
          content: helper
            ? `HELPER_${i}_ANSWER ${"the account's renewal notes ".repeat(650)}`
            : `READ_${i} ${"a page of the notes ".repeat(300)}`,
        },
      );
    }
    messages.push({
      id: "u2",
      role: "user",
      content: "Keep going LATEST_MARKER",
    });
    const base = conversation();
    const input = conversation({
      messages: [...(base.messages as unknown[]).slice(0, 2), ...messages],
      tools: [
        LOOKUP,
        { ...LOOKUP, name: "run_subagent", description: "Hand off a part." },
      ],
    });
    input.forwardedProps = { openbotModel: CLAUDE_MODEL, ...WINDOW };
    await stepAndContinue(anthropicEnv(provider.base), input, "a short result");
    assert.equal(provider.requests.length, 2, "no request was refused");
    for (const request of provider.requests) {
      assert.ok(fakeTokens(afterAnthropicEditing(request)) <= 128_000);
      // Anthropic is never asked to clear: the room alone made the room.
      assertKeepsAllThinking(request);
      const sent = sentResults(request.body);
      // The oldest helpers' answers made the room, as notes that say how to read them back.
      assert.match(
        sent.get("call_0") ?? "",
        /^\[Earlier result of run_subagent/,
      );
      assert.match(sent.get(`call_${helpers + 3}`) ?? "", /^READ_/);
    }
  } finally {
    await provider.close();
  }
});

/*
 * NOTHING CLEARED MID-RUN ON ANY ROUTE. The same thread, about 190,000 tokens as the engine estimates
 * it, on a model OpenBot says has a 1M window (`openbotContextWindow`). A route that named no rule
 * used to clear it from `MOST_TRIGGER_TOKENS` (100,000); FOUND IN THE HARNESS ROUND, 14 Dec 2026,
 * that clearing was what made a Bot read the same results back 25 to 170 times a task. Every route
 * now compacts as Claude Code does (Codex's rule on GPT), at 400,000 less 33,000 on a 1M window, so
 * the whole history goes on an OpenAI-compatible address as on a Claude route.
 */
/*
 * GPT KEEPS CODEX'S RULE ON EVERY HOST. FOUND BY THE CACHING STUDY, 14 Dec 2026: the rule was
 * picked by the address alone, so GPT behind a router, Bedrock or any OpenAI-compatible address took
 * that address's rule (Claude Code's) and not its own maker's. The same thread on the same address
 * and window: under Codex's rule (90% of the window, the 95% hard cap, OpenAI's 4 characters a
 * token) it goes whole; under the address's own rule, which a model of no named family keeps,
 * the room makes room for it.
 */
test("GPT on an OpenAI-compatible address keeps Codex's rule, as on OpenAI's own routes", async () => {
  const sendOn = async (model: { model: string }) => {
    const provider = await fakeProvider(
      behindWindow(1_000_000, OPENAI_TOO_LONG, lookupOnce),
    );
    try {
      // 50 results: about 400,000 characters, 100,000 tokens at Codex's 4 a token.
      const input = longThread(undefined, undefined, 50);
      input.forwardedProps = { openbotModel: model, ...WINDOW };
      await stepAndContinue(openAIEnv(provider.base), input, resultBody(50));
      assert.ok(provider.requests.length > 0);
      return provider.requests.map((request) => shape(request.body));
    } finally {
      await provider.close();
    }
  };
  for (const { whole, notes } of await sendOn(GPT_MODEL)) {
    assert.equal(notes.length, 0, "no old result cleared under Codex's rule");
    assert.ok(whole.length >= 50, "every result whole");
  }
  const other = await sendOn(OPENAI_MODEL);
  assert.ok(
    other.some(({ notes }) => notes.length > 0),
    "the address's own rule makes room for the same thread",
  );
});

test("A model with a 1M window keeps its whole history below Claude Code's point, on an OpenAI-compatible address as on Claude", async () => {
  const provider = await fakeProvider(
    behindWindow(1_000_000, OPENAI_TOO_LONG, lookupOnce),
  );
  try {
    // 80 results: about 190,000 tokens at the table's characters per token.
    const input = longThread(undefined, undefined, 80);
    input.forwardedProps = {
      openbotModel: OPENAI_MODEL,
      openbotContextWindow: 1_000_000,
    };
    await stepAndContinue(openAIEnv(provider.base), input, resultBody(RESULTS));
    assert.ok(provider.requests.length > 0);
    for (const request of provider.requests) {
      const { whole, notes } = shape(request.body);
      assert.equal(notes.length, 0, "no old result cleared");
      assert.ok(whole.length >= 80, "every result whole");
    }
  } finally {
    await provider.close();
  }
  const claude = await fakeProvider(
    behindWindow(1_000_000, ANTHROPIC_TOO_LONG, lookupOnce),
  );
  try {
    const input = longThread();
    input.forwardedProps = {
      openbotModel: CLAUDE_MODEL,
      openbotContextWindow: 1_000_000,
    };
    await stepAndContinue(anthropicEnv(claude.base), input, "a short result");
    assert.ok(claude.requests.length > 0);
    // Claude Code's rule: compaction at 367,000 on a 1M window, so about 190,000 goes whole, and
    // Anthropic is never asked to clear.
    for (const request of claude.requests) {
      assertKeepsAllThinking(request);
      const { whole, notes } = shape(request.body);
      assert.equal(whole.length, RESULTS, "the whole history, uncleared");
      assert.equal(notes.length, 0);
    }
  } finally {
    await claude.close();
  }
});

/*
 * Claude Code's rule asks Anthropic to clear nothing on a Claude route; its one edit keeps every
 * earlier thought. A proxy that refuses context editing refuses that edit once: the request is asked
 * again without it, the address is remembered for the process, and every later request goes without
 * it from the start. Past the hard cap the room clears here, by the same rule as on any provider.
 */
test("Claude behind a proxy that refuses context editing: refused once, asked again without it, never sent it again, and past the hard cap cleared here", async () => {
  const provider = await fakeProvider(
    behindWindow(
      128_000,
      ANTHROPIC_TOO_LONG,
      () => ({ text: "Carried on." }),
      (request) =>
        request.body.context_management ? PROXY_REFUSES_EDITING : undefined,
    ),
  );
  try {
    const env = anthropicEnv(provider.base);
    const input = longThread();
    input.forwardedProps = { openbotModel: CLAUDE_MODEL, ...WINDOW };
    await withEngine({ env }, async (base) => {
      const first = await run(base, input);
      assert.equal(runEnd(first.events).type, "RUN_FINISHED");
      const second = await run(base, { ...input, runId: "run-2" });
      assert.equal(runEnd(second.events).type, "RUN_FINISHED");
    });
    // The first request carried the edit and was refused; the two answered ever after carry none.
    assert.equal(provider.requests.length, 3, "refused once");
    assertKeepsAllThinking(provider.requests[0]!);
    for (const request of provider.requests.slice(1)) {
      assert.equal(request.body.context_management, undefined);
      assert.ok(
        !String(request.headers["anthropic-beta"] ?? "").includes(
          CONTEXT_EDITING_BETA,
        ),
      );
      // Cleared here by the same rule as on any other provider.
      const { whole, notes } = shape(request.body);
      assert.ok(notes.length > 0);
      assert.equal(whole.length + notes.length, RESULTS);
      assert.ok(whole.includes(`call_${RESULTS - 1}`));
    }
  } finally {
    await provider.close();
  }
});

test("A smaller window: the refused call is retried cleared harder, and the run that carries it on gets through the same way", async () => {
  // Ten whole results are too many for this window; three fit.
  const provider = await fakeProvider(
    behindWindow(25_000, OPENAI_TOO_LONG, lookupOnce),
  );
  try {
    const env = openAIEnv(provider.base);
    const input = longThread();
    input.forwardedProps = { openbotModel: OPENAI_MODEL, ...WINDOW };
    const { second } = await stepAndContinue(env, input, resultBody(61));
    // The first run: refused once, then the stage that fits. The thread keeps that stage, so the
    // run after the hand-back starts there and is not refused first: a long task carried on step
    // after step is refused once, not once a step.
    assert.equal(provider.requests.length, 3);
    const refused = shape(provider.requests[0]!.body);
    const retried = shape(provider.requests[1]!.body);
    // The newest whole, as many as the harder try's share of the room holds; the rest cleared.
    assert.ok(retried.notes.length > refused.notes.length);
    assert.ok(retried.whole.includes("call_59"), "call_59 whole");
    const nth = (id: string) => Number(id.replace("call_", ""));
    const newestNote = Math.max(...retried.notes.map(nth));
    for (const id of retried.whole)
      assert.ok(nth(id) > newestNote, `${id} whole, newer than every note`);
    /*
     * The run that carries the turn on starts at that stage and trigger, so it is not refused, and
     * is replayed like any other: what the retry cleared stays cleared, in the same words, and only
     * a stretch past it is cleared once the lower trigger is passed again. This window holds about
     * three of these results, so here that is on the next step; on a 200-step task it is rare (the
     * test below).
     */
    const next = shape(provider.requests[2]!.body);
    for (const id of retried.notes) assert.ok(next.notes.includes(id), id);
    assert.ok(next.whole.includes("call_new"));
    assert.equal(
      second.events
        .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
        .map((event) => event.delta)
        .join(""),
      "Done. FINAL_WORDS",
    );
  } finally {
    await provider.close();
  }
});

/** Whether a request is the engine asking its model for a summary of the earlier part. */
const isSummaryRequest = (request: Recorded) =>
  JSON.stringify(request.body.system ?? request.body.messages).includes(
    SUMMARY_INSTRUCTIONS.slice(0, 60),
  );

test("A latest message too long even alone ends the run with OPENBOT_MODEL_MESSAGE_TOO_LONG and the provider's words", async () => {
  const provider = await fakeProvider(
    behindWindow(20_000, ANTHROPIC_TOO_LONG, (request) =>
      isSummaryRequest(request)
        ? { text: "SUMMARY_MARKER the person started a long task." }
        : { text: "never" },
    ),
  );
  try {
    const env = anthropicEnv(provider.base);
    const latest = `HUGE_LATEST ${"paste ".repeat(70_000)}`;
    const earlier = `EARLY_LONG ${"context ".repeat(1_000)}`;
    const input = longThread(latest, earlier);
    input.forwardedProps = { openbotModel: CLAUDE_MODEL, ...WINDOW };
    const result = await withEngine({ env }, (base) => run(base, input));
    const end = runEnd(result.events);
    assert.equal(end.type, "RUN_ERROR");
    assert.equal(end.code, "OPENBOT_MODEL_MESSAGE_TOO_LONG");
    assert.match(
      String(end.message),
      /^prompt is too long: \d+ tokens > 20000 maximum$/,
    );
    assert.ok(!types(result.events).includes("MESSAGES_SNAPSHOT"));

    /*
     * The first try, then straight to the stages that summarize (clearing old results alone could
     * not fit a request this size: `nextStage`), each harder; the summary asked for once, in pieces.
     */
    const steps = provider.requests.filter(
      (request) => !isSummaryRequest(request),
    );
    const summaries = provider.requests.filter(isSummaryRequest);
    assert.equal(steps.length, 3);
    assert.ok(summaries.length >= 1);
    for (const request of summaries) {
      const asked = JSON.stringify(request.body.messages);
      assert.ok(
        !asked.includes("HUGE_LATEST"),
        "the latest message is not summarized",
      );
    }
    assert.ok(
      summaries.some((request) =>
        JSON.stringify(request.body.messages).includes("EARLY_LONG"),
      ),
    );
    const [first, stage2, stage3] = steps.map((request) => request.body);
    // Even after all Anthropic could clear, the first is past the shared ceiling, so the room clears
    // its old results here too (`nativeCeiling`).
    assert.ok(shape(first!).notes.length > 0, "the room clears the first");
    const firstUser = (body: Record<string, unknown>) =>
      JSON.stringify((body.messages as Block[])[0]!.content);
    // Stages 2 and 3 give up everything before the latest message for its summary, as Claude Code
    // compacts: no earlier call or result is sent at all.
    for (const body of [stage2!, stage3!]) {
      assert.ok(
        firstUser(body).includes(SUMMARY_NOTE_START.slice(1, 40)),
        firstUser(body).slice(0, 400),
      );
      assert.ok(firstUser(body).includes("SUMMARY_MARKER"));
      // After the summary, the Bot is told to carry on without asking, acknowledging or recapping,
      // as Claude Code tells its model after every compaction.
      const said = firstUser(body);
      const carryOn = JSON.stringify(SUMMARY_CARRY_ON).slice(1, -1);
      assert.ok(said.includes(carryOn), said.slice(-400));
      assert.ok(said.indexOf("SUMMARY_MARKER") < said.indexOf(carryOn));
      assert.ok(!JSON.stringify(body).includes("EARLY_LONG"));
      assert.equal(shape(body).results.size, 0);
    }
    // The latest message itself is never cut.
    for (const body of [first!, stage2!, stage3!])
      assert.ok(JSON.stringify(body).includes(latest));
  } finally {
    await provider.close();
  }
});

test("recall_earlier_results reads a cleared result back whole by call_id, and finds results by words", async () => {
  const provider = await fakeProvider(
    behindWindow(128_000, OPENAI_TOO_LONG, (_, answered) =>
      answered === 0
        ? {
            calls: [
              {
                id: "recall_1",
                name: "recall_earlier_results",
                args: { call_id: "call_5" },
              },
              {
                id: "recall_2",
                name: "recall_earlier_results",
                args: { words: "QUARTERLY zebra" },
              },
            ],
          }
        : { text: "Found them." },
    ),
  );
  try {
    const env = openAIEnv(provider.base);
    const input = longThread();
    input.forwardedProps = { openbotModel: OPENAI_MODEL, ...WINDOW };
    const result = await withEngine({ env }, (base) => run(base, input));
    assert.equal(runEnd(result.events).type, "RUN_FINISHED");
    assert.equal(provider.requests.length, 2, "a recall is answered here");

    const first = provider.requests[0]!.body;
    assert.deepEqual(
      (first.tools as { function: { name: string } }[]).map(
        (tool) => tool.function.name,
      ),
      ["lookup", "recall_earlier_results"],
    );
    assert.ok(shape(first).notes.includes("call_5"), "call_5 was cleared");

    const recalled = sentResults(provider.requests[1]!.body);
    assert.equal(
      recalled.get("recall_1"),
      `Result of lookup (call_id "call_5"):\n${resultBody(5)}`,
    );
    const found = recalled.get("recall_2")!;
    // The three most recent results about a quarterly zebra, newest first: 56, 49, 42.
    assert.ok(
      found.startsWith(
        `Result of lookup (call_id "call_56"):\n${resultBody(56)}`,
      ),
    );
    assert.ok(found.includes(`Result of lookup (call_id "call_49"):`));
    assert.ok(found.includes(`Result of lookup (call_id "call_42"):`));
    assert.ok(!found.includes(`(call_id "call_35")`));
    // Three whole results run past 20,000 characters: cut, and it says so.
    assert.ok(
      found.endsWith(
        "[Cut here: what was recalled ran past 20,000 characters.]",
      ),
    );
    assert.ok(found.length < 20_100);
  } finally {
    await provider.close();
  }
});

test("A Bot with no tools is not offered recall_earlier_results", async () => {
  const provider = await fakeProvider(() => ({ text: "ok" }));
  try {
    await withEngine({ env: openAIEnv(provider.base) }, (base) =>
      run(
        base,
        conversation({
          forwardedProps: { openbotModel: OPENAI_MODEL, ...WINDOW },
        }),
      ),
    );
    assert.equal(provider.requests[0]!.body.tools, undefined);
  } finally {
    await provider.close();
  }
});

/*
 * THE CLEARING BOUNDARY HOLDS STILL BETWEEN CLEARINGS. Found in the waste audit after 1.2.7: past
 * the trigger every step cleared all but the last ten results, so each new result pushed one more
 * out and what the provider had cached changed on every step of a long task. A 200-step task, each
 * step a run of its own as the server carries it on, with results from 1,000 to 12,000 characters:
 * what one step sends is exactly the start of what the next sends, except on the few steps that
 * clear, and each of those clears down to the low watermark.
 */
test("A 200-step task: the cleared prefix changes only when the trigger is passed again, not on every step", async () => {
  const STEPS = 200;
  const provider = await fakeProvider(() => ({ text: "ok" }));
  const body = (i: number) =>
    JSON.stringify({
      page: i,
      rows: Array.from({ length: 20 + ((i * 37) % 150) }, (_, row) => ({
        id: `row-${i}-${row}`,
        etag: `${(i * 2654435761 + row * 40503) % 4294967296}`.padStart(
          10,
          "0",
        ),
        status: row % 3 ? "open" : "closed",
      })),
    });
  const base = conversation();
  const thread: Record<string, unknown>[] = [
    ...(base.messages as Record<string, unknown>[]).slice(0, 2),
    { id: "u1", role: "user", content: "Read every page of the register." },
  ];
  try {
    await withEngine({ env: openAIEnv(provider.base) }, async (engine) => {
      for (let i = 0; i < STEPS; i += 1) {
        thread.push(
          {
            id: `a${i}`,
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: `call_${i}`,
                type: "function",
                function: {
                  name: "lookup",
                  arguments: JSON.stringify({ q: `page ${i}` }),
                },
              },
            ],
          },
          {
            id: `t${i}`,
            role: "tool",
            toolCallId: `call_${i}`,
            content: body(i),
          },
        );
        const result = await run(
          engine,
          conversation({
            runId: `run-${i}`,
            messages: [...thread],
            tools: [LOOKUP],
            forwardedProps: { openbotModel: OPENAI_MODEL, ...WINDOW },
          }),
        );
        assert.equal(runEnd(result.events).type, "RUN_FINISHED");
      }
    });
    assert.equal(provider.requests.length, STEPS);
    const sent = provider.requests.map(
      (request) => request.body.messages as Block[],
    );
    // A stretch in characters as sent: several results, never one.
    const chars = (messages: Block[]) => JSON.stringify(messages).length;
    let changed = 0;
    for (let step = 1; step < STEPS; step += 1) {
      const before = sent[step - 1]!;
      const now = sent[step]!;
      const kept = before.every(
        (message, index) =>
          JSON.stringify(message) === JSON.stringify(now[index]),
      );
      if (kept) continue;
      changed += 1;
      // A step that clears frees a stretch: what it sends is well under what the step before sent.
      assert.ok(
        chars(now) < chars(before) - 40_000,
        `step ${step} cleared a stretch, not one result`,
      );
    }
    // The task passed the trigger many times over (about 1.4 million characters of results); the
    // prefix changed only on the steps that cleared a stretch.
    assert.ok(
      JSON.stringify(sent.at(-1)).length < JSON.stringify(thread).length / 4,
    );
    assert.ok(changed >= 3, `the task cleared ${changed} times`);
    assert.ok(changed <= STEPS / 10, `the prefix changed on ${changed} steps`);
    // The newest results always went whole, and every cleared one as its shared note.
    const last = shape(provider.requests.at(-1)!.body).results;
    for (let i = STEPS - KEEP; i < STEPS; i += 1)
      assert.equal(last.get(`call_${i}`), body(i));
    let notes = 0;
    for (const [id, content] of last) {
      const i = Number(id.slice("call_".length));
      if (content === body(i)) continue;
      notes += 1;
      assert.equal(
        content,
        previewNote({ callId: id, tool: "lookup", text: body(i) }),
      );
    }
    assert.ok(notes > 0);
  } finally {
    await provider.close();
  }
});

/*
 * AND AFTER A REFUSAL TOO. FOUND ON OPENBOT CLOUD, 8 Dec 2026: once a provider refused a step as too
 * long, every later step of the turn cleared every result but the last three, one more each step, so
 * a long task refused once rewrote the provider's cache on every call for the rest of the turn. Now
 * the turn clears past the largest request the provider took, held between clearings like any other.
 */
/*
 * AND BY CODEX'S RULE (GPT, on any host). FOUND 15 Dec 2026: the room counted a refused request at
 * the table's 3.0 characters a token and cleared it by Codex's rule at 4, so the lowered trigger and
 * what the clearing measured were in different units: the harder tries cleared nothing, each was
 * refused again, and at step 31 the run ended OPENBOT_MODEL_MESSAGE_TOO_LONG. One rate a room now
 * (`charsPerTokenOf`, shared/one-token-rate.ts).
 */
for (const [who, model] of [
  ["a model of no named family", OPENAI_MODEL],
  ["GPT, by Codex's rule", GPT_MODEL],
] as const)
  test(`A 200-step task refused once (${who}): the prefix still changes only when the lower trigger is passed again`, async () => {
    const STEPS = 200;
    // About 210,000 characters: under where the run first clears, so the provider refuses once.
    const provider = await fakeProvider(
      behindWindow(70_000, OPENAI_TOO_LONG, () => ({ text: "ok" })),
    );
    const body = (i: number) =>
      `PAGE_${i} ${"register row with an id, a status and a note; ".repeat(40 + ((i * 37) % 200))}`;
    const base = conversation();
    const thread: Record<string, unknown>[] = [
      ...(base.messages as Record<string, unknown>[]).slice(0, 2),
      { id: "u1", role: "user", content: "Read every page of the register." },
    ];
    try {
      await withEngine({ env: openAIEnv(provider.base) }, async (engine) => {
        for (let i = 0; i < STEPS; i += 1) {
          thread.push(
            {
              id: `a${i}`,
              role: "assistant",
              content: "",
              toolCalls: [
                {
                  id: `call_${i}`,
                  type: "function",
                  function: {
                    name: "lookup",
                    arguments: JSON.stringify({ q: `page ${i}` }),
                  },
                },
              ],
            },
            {
              id: `t${i}`,
              role: "tool",
              toolCallId: `call_${i}`,
              content: body(i),
            },
          );
          const result = await run(
            engine,
            conversation({
              // A thread of its own: what a thread's turn learned is kept by thread.
              threadId: `thread-refused-once-${model.model}`,
              runId: `run-${i}`,
              messages: [...thread],
              tools: [LOOKUP],
              forwardedProps: { openbotModel: model, ...WINDOW },
            }),
          );
          assert.equal(
            runEnd(result.events).type,
            "RUN_FINISHED",
            `step ${i}: ${JSON.stringify(runEnd(result.events)).slice(0, 400)}`,
          );
        }
      });
      const refused = provider.requests.filter(
        (request) => fakeTokens(request.body) > 70_000,
      );
      /*
       * Refused once, or twice where what fitted before holds more calls and notes than the estimate
       * counts by now; never once a step.
       */
      assert.ok(
        refused.length >= 1 && refused.length <= 2,
        `refused ${refused.length} times`,
      );
      const sent = provider.requests
        .filter((request) => fakeTokens(request.body) <= 70_000)
        .map((request) => request.body.messages as Block[]);
      assert.equal(sent.length, STEPS);
      let changed = 0;
      // A stretch in characters as sent: several results, never one.
      const chars = (messages: Block[]) => JSON.stringify(messages).length;
      for (let step = 1; step < STEPS; step += 1) {
        const before = sent[step - 1]!;
        const now = sent[step]!;
        if (
          before.every(
            (message, index) =>
              JSON.stringify(message) === JSON.stringify(now[index]),
          )
        )
          continue;
        changed += 1;
        // A step that changes the prefix clears a stretch, never one result: measured on what the
        // step before sent, so the step's own new result doesn't hide what was cleared.
        const kept = now.slice(0, before.length);
        const cleared = before.filter(
          (message, index) =>
            JSON.stringify(message) !== JSON.stringify(kept[index]),
        ).length;
        assert.ok(
          cleared >= 2 && chars(kept) < chars(before),
          `step ${step} cleared a stretch, not one result (${cleared} messages, ${chars(before)} -> ${chars(kept)})`,
        );
      }
      /*
       * The refusal named the window (70,000), so every later run of the turn starts inside it, as on a
       * model whose window the catalogue lists (shared/learned-window.ts): it clears at 37,000, past
       * the room an answer takes, and more often than on a larger window. Still a stretch at a time:
       * the prefix changes on a small share of the steps.
       */
      assert.ok(changed <= STEPS / 6, `the prefix changed on ${changed} steps`);
    } finally {
      await provider.close();
    }
  });

/*
 * WHERE THE SERVER MADE ROOM, A FIRST TRY GOES AS IT CAME. OpenBot's server makes room in what it
 * sends every Bot by the same shared rule, counted in the provider's own tokens, and forwards what it
 * applied (`forwardedProps.openbotContextRoom`). Cleared again here, by characters, the engine would
 * clear at other places than the server, and move what the provider cached a step apart from it. A
 * harder try after a refusal is still made here: the refusal is the engine's to answer.
 */
test("Where the server made room, a step's first try is sent as it came; a harder try is still cleared here", () => {
  const input = longThread();
  const messages = modelMessages(
    input.messages as Parameters<typeof modelMessages>[0],
  );
  const asCame = roomFor(messages, {
    stage: 0,
    clearsOnServer: false,
    serverMadeRoom: true,
  });
  assert.deepEqual(asCame, messages);
  for (const [at, message] of asCame.entries())
    assert.equal(message, messages[at], "the very messages, not copies");

  // Nothing forwarded: the engine makes room itself, by the same rule.
  const own = roomFor(messages, { stage: 0, clearsOnServer: false });
  const notes = own.filter(
    (message) =>
      message.getType() === "tool" &&
      String(message.content).startsWith("[Earlier result of "),
  );
  assert.ok(notes.length > 0);

  // After a refusal, cleared harder here even where the server made room.
  const harder = roomFor(messages, {
    stage: 1,
    clearsOnServer: false,
    serverMadeRoom: true,
    trigger: 25_000,
  });
  assert.ok(
    harder.filter(
      (message) =>
        message.getType() === "tool" &&
        String(message.content).startsWith("[Earlier result of "),
    ).length > notes.length,
  );
});

/*
 * NX-11: a lookup that failed, cleared to make room, still says it failed and what it named, from
 * LangChain's own `status: "error"` and the call's arguments. FAILED BEFORE: the note kept only the
 * first characters, which here say nothing of a failure.
 */
test("A failed lookup cleared to make room still says it failed, and what it named", () => {
  const messages = [
    new HumanMessage({ id: "ask", content: "Write the handoff page." }),
    new AIMessage({
      content: "",
      tool_calls: [
        {
          id: "gmail-404",
          name: "GMAIL_FETCH_MESSAGE_BY_THREAD_ID",
          args: { thread_id: "1a1bf4bef193454c" },
        },
      ],
    }),
    new ToolMessage({
      tool_call_id: "gmail-404",
      status: "error",
      content: `Lookup did not complete. ${"x".repeat(2_000)}`,
    }),
    ...Array.from({ length: 8 }, (_, at) => [
      new AIMessage({
        content: "",
        tool_calls: [{ id: `read-${at}`, name: "read_transcript", args: {} }],
      }),
      new ToolMessage({
        tool_call_id: `read-${at}`,
        content: "[00:01] Speaker: the renewal notes. ".repeat(1_000),
      }),
    ]).flat(),
  ];
  const sent = roomFor(messages, {
    stage: 0,
    clearsOnServer: false,
    trigger: 60_000,
  });
  const note = sent.find(
    (message) =>
      message.getType() === "tool" &&
      (message as ToolMessage).tool_call_id === "gmail-404",
  );
  assert.ok(note);
  assert.ok(
    String(note.content).includes(
      'Failed: GMAIL_FETCH_MESSAGE_BY_THREAD_ID(thread_id "1a1bf4bef193454c") → failed',
    ),
    String(note.content),
  );
  // And still marked failed to the provider.
  assert.equal((note as ToolMessage).status, "error");
});

test("A note says how to read a result back only where the run offers recall_earlier_results", () => {
  const messages = modelMessages(
    longThread().messages as Parameters<typeof modelMessages>[0],
  );
  for (const recall of [true, false]) {
    const sent = roomFor(messages, { stage: 0, clearsOnServer: false, recall });
    const note = sent.find(
      (message) =>
        message.getType() === "tool" &&
        String(message.content).startsWith("[Earlier result of "),
    );
    assert.ok(note);
    assert.equal(
      String(note.content).includes("recall_earlier_results"),
      recall,
    );
  }
});
