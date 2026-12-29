/**
 * A provider that fails part way through an answer, after the model had begun to write it, is asked
 * again by this engine, and the turn goes on: no RUN_ERROR, nothing for the person to press, no call
 * run twice, no words said twice (src/retry.ts, run.ts `endsAtFinishedCalls`).
 *
 * SEEN 18 Dec 2026: OpenAI sent a server error part way through an answer that had said a line and
 * begun a call. The engine ended the run for the server to carry on; the server, which leaves a
 * built-in Bot's retries to the Bot while a person watches, didn't; so the turn stopped. Here the
 * fake provider sends each wire's own in-stream error where the answer is cut (`cutWith`): OpenAI's
 * Responses `event: error` with `server_error`, and Anthropic's `event: error` with an
 * `overloaded_error`, after a line and part of a call's arguments, or after a whole call and part of
 * the next. Made-up words and tools throughout.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { inspect } from "node:util";
import { RETRIES, useRetryTiming } from "../src/retry.ts";
import { type Call, fakeProvider, type Responder } from "./fake-provider.ts";
import {
  conversation,
  type Event,
  pendingOf,
  run,
  threadAfter,
  withEngine,
} from "./helpers.ts";

// Ten tries at Claude Code's backoff take two minutes; the rule is the same at a millisecond.
let restore: () => void;
before(() => {
  restore = useRetryTiming({ firstWaitMs: 1, longestWaitMs: 2 });
});
after(() => restore());

const KITE_TOOL = {
  name: "order_kite",
  description: "Order a kite in a colour.",
  parameters: {
    type: "object",
    properties: { colour: { type: "string" }, note: { type: "string" } },
    required: ["colour", "note"],
  },
};

const LINE = "Ordering the teal kite now.";

/** A call long enough that a cut after its first piece leaves it half written. */
const call = (id: string, colour = "teal"): Call => ({
  id,
  name: KITE_TOOL.name,
  args: { colour, note: "Leave it by the shed door. ".repeat(6) },
});

type Wire = "anthropic" | "responses";

/** Each wire's own error part way through an answer that began with a 200. */
const MID_ANSWER: Record<Wire, unknown> = {
  // As OpenAI's Responses API streams one (platform docs, "Streaming events: error").
  responses: {
    type: "error",
    code: "server_error",
    message:
      "The server had an error processing your request. Sorry about that! You can retry your request.",
    param: null,
    sequence_number: 99,
  },
  // As Anthropic streams one (platform.claude.com/docs/en/api/errors, "Errors during streaming").
  anthropic: {
    type: "error",
    error: { type: "overloaded_error", message: "Overloaded" },
  },
};

function envFor(wire: Wire, base: string): Record<string, string> {
  if (wire === "anthropic")
    return {
      BOT_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "sk-ant-test",
      ANTHROPIC_BASE_URL: base,
    };
  return {
    BOT_PROVIDER: "openai",
    BOT_MODEL: "gpt-5.6-terra",
    OPENAI_API_KEY: "sk-test",
    OPENAI_BASE_URL: `${base}/v1`,
  };
}

async function answer(
  wire: Wire,
  respond: Responder,
  forwardedProps: Record<string, unknown> = {},
) {
  const fake = await fakeProvider(respond);
  try {
    const input = conversation({ tools: [KITE_TOOL], forwardedProps });
    const result = await withEngine({ env: envFor(wire, fake.base) }, (base) =>
      run(base, input),
    );
    return { input, events: result.events, requests: fake.requests };
  } finally {
    await fake.close();
  }
}

const words = (events: Event[]) =>
  events
    .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
    .map((event) => String(event.delta))
    .join("");

const customs = (events: Event[], name: string) =>
  events.filter((event) => event.type === "CUSTOM" && event.name === name);

const ends = (events: Event[], id: string) =>
  events.filter(
    (event) => event.type === "TOOL_CALL_END" && event.toolCallId === id,
  ).length;

function finished(events: Event[]): void {
  const last = events.at(-1)!;
  assert.equal(last.type, "RUN_FINISHED", inspect(last, { depth: 4 }));
  assert.equal(events.filter((event) => event.type === "RUN_ERROR").length, 0);
}

/** The calls the caller's thread holds once the run's events are applied, by id. */
async function callsKept(
  input: Record<string, unknown>,
  events: Event[],
): Promise<string[]> {
  const thread = await threadAfter(input, events);
  return thread.flatMap((message) =>
    message.role === "assistant"
      ? (message.toolCalls ?? []).map((one) => one.id)
      : [],
  );
}

/** The words the caller's thread holds for the run's answer. */
async function wordsKept(
  input: Record<string, unknown>,
  events: Event[],
): Promise<string> {
  const before = new Set(
    (input.messages as { id: string }[]).map((message) => message.id),
  );
  const thread = await threadAfter(input, events);
  return thread
    .filter(
      (message) => message.role === "assistant" && !before.has(message.id),
    )
    .map((message) =>
      typeof message.content === "string" ? message.content : "",
    )
    .join("");
}

for (const wire of ["responses", "anthropic"] as const) {
  for (const unattended of [false, true]) {
    const who = unattended ? "nobody watching" : "somebody watching";
    test(`${wire}, ${who}: an error part way through a call it was still writing is asked again; the call runs once, the words are said once`, async () => {
      const { input, events, requests } = await answer(
        wire,
        (_, index) =>
          index === 0
            ? {
                text: LINE,
                calls: [call("call_cut")],
                cut: true,
                cutWith: MID_ANSWER[wire],
              }
            : { calls: [call("call_whole")] },
        unattended ? { openbotUnattended: true } : {},
      );
      finished(events);
      assert.equal(requests.length, 2, "asked again once, by the engine");
      assert.equal(customs(events, "openbot.reconnecting").length, 1);
      assert.equal(customs(events, "openbot.reconnected").length, 1);
      // The try after the break carried the line on, rather than saying it again.
      assert.ok(
        requests[1]!.raw.includes(LINE),
        "the line went with the next try",
      );
      assert.equal(words(events), LINE, "the line was said once");
      assert.equal(await wordsKept(input, events), LINE);
      // The half-written call was closed on the stream and never handed back; the whole one was.
      assert.equal(ends(events, "call_cut"), 1, "the cut call is closed");
      assert.deepEqual(pendingOf(events), ["call_whole"]);
      assert.deepEqual(await callsKept(input, events), ["call_whole"]);
    });
  }

  test(`${wire}: an error after a call was finished ends the step at that call: never asked again, the call handed back once, the half-written one left out`, async () => {
    const { input, events, requests } = await answer(wire, () => ({
      text: LINE,
      calls: [call("call_first"), call("call_second", "red")],
      cut: "after-first-call",
      cutWith: MID_ANSWER[wire],
    }));
    finished(events);
    // The caller may be running the first call already: a new try could write it a second time.
    assert.equal(requests.length, 1, "never asked again");
    assert.equal(customs(events, "openbot.reconnecting").length, 0);
    assert.equal(
      ends(events, "call_first"),
      1,
      "the finished call closed once",
    );
    assert.deepEqual(pendingOf(events), ["call_first"]);
    assert.deepEqual(await callsKept(input, events), ["call_first"]);
    assert.equal(await wordsKept(input, events), LINE);
  });

  test(`${wire}: an answer that fails part way every time is asked again ${RETRIES} times, then the run ends saying so, with the tries it made`, async () => {
    const { events, requests } = await answer(wire, () => ({
      calls: [call("call_cut")],
      cut: true,
      cutWith: MID_ANSWER[wire],
    }));
    assert.equal(requests.length, RETRIES + 1);
    const last = events.at(-1)!;
    assert.equal(last.type, "RUN_ERROR", inspect(last, { depth: 4 }));
    // The retries it made go on the RUN_ERROR, so nothing after it stacks its own on them.
    assert.equal(
      (last.metadata as { retryCount?: number } | undefined)?.retryCount,
      RETRIES,
    );
    assert.equal(
      events.filter((event) => event.type === "RUN_FINISHED").length,
      0,
    );
  });
}
