/**
 * A WORD NOW AND THEN ON A LONG JOB. Live, Claude Sonnet 5.5 on this engine wrote one line on a
 * 30-step job. After five silent tool steps in a row, the next model call is sent a short reminder
 * to say a line, right after the latest results (Anthropic's harness reminder, progress-reminder.ts).
 * One per silent stretch, none on a short job, a line from the model starts the count again, and
 * the person never sees it.
 *
 * Driven as the server drives a long job: each step is a run of its own, whose call is handed back,
 * answered, and sent back with the whole thread. Read where it matters: the requests the provider
 * receives, and the AG-UI events the person's screen is drawn from.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { REMINDER, REMINDER_IN_TURN } from "../src/progress-reminder.ts";
import {
  fakeProvider,
  type Recorded,
  type Responder,
  type Turn,
} from "./fake-provider.ts";
import {
  conversation,
  type Event,
  pendingOf,
  run,
  threadAfter,
  WEATHER_TOOL,
  withEngine,
} from "./helpers.ts";

const LINE = "Ten cities checked so far; all dry. Moving on to the coast.";

type Provider = "anthropic" | "openai" | "google";

function envFor(provider: Provider, base: string): Record<string, string> {
  if (provider === "anthropic")
    return {
      BOT_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "sk-ant-test",
      ANTHROPIC_BASE_URL: base,
    };
  if (provider === "google")
    return {
      BOT_PROVIDER: "google",
      GOOGLE_API_KEY: "AIza-test",
      GOOGLE_GENERATIVE_AI_BASE_URL: `${base}/v1beta`,
    };
  return {
    BOT_PROVIDER: "openai",
    OPENAI_API_KEY: "sk-test",
    OPENAI_BASE_URL: `${base}/v1`,
  };
}

const call = (step: number) => ({
  id: `call_${step}`,
  name: "get_weather",
  args: { city: `City ${step}` },
});

/** A step as Claude Sonnet 5.5 streams it under `display: "updates"`: a progress update or none. */
function claudeStep(step: number, line?: string): Turn {
  return {
    thinking: [
      { thinking: "", signature: `sig-${step}` },
      ...(line ? [{ thinking: line, signature: `sig-line-${step}` }] : []),
    ],
    calls: [call(step)],
  };
}

/** A step as any other model streams it: its words, if any, then the call. */
function plainStep(step: number, line?: string): Turn {
  return { ...(line ? { text: line } : {}), calls: [call(step)] };
}

type Job = {
  provider: Provider;
  model: string;
  /** How many tool steps the job takes before its answer. */
  steps: number;
  /** The steps (1-based) that say a line. */
  lines?: number[];
};

/**
 * One job, run to its answer the way the server runs it: every run's handed-back call answered and
 * the thread sent back whole. Returns every request the provider got and every event streamed.
 */
async function runJob(job: Job): Promise<{
  requests: Recorded[];
  events: Event[];
  snapshot: Record<string, unknown>[];
}> {
  const said = new Set(job.lines ?? []);
  const step =
    job.provider === "anthropic" && job.model.includes("5-5")
      ? claudeStep
      : plainStep;
  const respond: Responder = (_request, index) =>
    index < job.steps
      ? step(index + 1, said.has(index + 1) ? LINE : undefined)
      : { text: "All 30 cities are dry this weekend." };
  const provider = await fakeProvider(respond);
  const events: Event[] = [];
  let snapshot: Record<string, unknown>[] = [];
  try {
    await withEngine(
      { env: envFor(job.provider, provider.base) },
      async (base) => {
        let input = conversation({
          tools: [WEATHER_TOOL],
          forwardedProps: { openbotModel: { model: job.model } },
        });
        for (let runs = 0; runs <= job.steps; runs += 1) {
          const result = await run(base, { ...input, runId: `run-${runs}` });
          events.push(...result.events);
          assert.equal(
            result.events.at(-1)?.type,
            "RUN_FINISHED",
            `run ${runs}`,
          );
          snapshot = (await threadAfter(
            { ...input, runId: `run-${runs}` },
            result.events,
          )) as unknown as Record<string, unknown>[];
          const pending = pendingOf(result.events) ?? [];
          if (pending.length === 0) break;
          input = {
            ...input,
            messages: [
              ...snapshot,
              ...pending.map((id) => ({
                id: `result-${id}`,
                role: "tool",
                toolCallId: id,
                content: "18C and dry",
              })),
            ],
          };
        }
      },
    );
    return { requests: provider.requests, events, snapshot };
  } finally {
    await provider.close();
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Record<string, unknown>[])
    .map((part) => (typeof part?.text === "string" ? part.text : ""))
    .join("");
}

/** The messages a request carried, in its provider's shape. */
function messagesOf(request: Recorded): Record<string, unknown>[] {
  const body = request.body;
  if (Array.isArray(body.messages))
    return body.messages as Record<string, unknown>[];
  if (Array.isArray(body.input)) return body.input as Record<string, unknown>[];
  return (body.contents ?? []) as Record<string, unknown>[];
}

/** Where a request carried the reminder: the index of each message holding it. */
function remindersIn(request: Recorded): number[] {
  return messagesOf(request).flatMap((message, index) => {
    const parts = message.parts as Record<string, unknown>[] | undefined;
    const words = parts ? textOf(parts) : textOf(message.content);
    return words.includes(REMINDER) ? [index] : [];
  });
}

function assertNeverShown(
  events: Event[],
  snapshot: Record<string, unknown>[],
) {
  // Shown either way: as the Bot's words, or as a status line.
  const streamed = events
    .filter(
      (event) =>
        event.type === "TEXT_MESSAGE_CONTENT" ||
        event.type === "REASONING_MESSAGE_CONTENT",
    )
    .map((event) => String(event.delta))
    .join("");
  assert.ok(!streamed.includes("hasn't heard"), "no reminder streamed");
  assert.ok(
    !JSON.stringify(snapshot).includes("hasn't heard"),
    "no reminder in the thread the person sees",
  );
}

test("A 30-step job that stays silent on Claude Sonnet 5.5: reminded once, after the fifth silent step, as a system message that stays where it was sent", async () => {
  const { requests, events, snapshot } = await runJob({
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    steps: 30,
  });
  assert.equal(requests.length, 31, "30 steps and the answer");
  // Requests 0 to 4 make steps 1 to 5: nothing yet.
  for (const request of requests.slice(0, 5))
    assert.deepEqual(remindersIn(request), []);
  // Request 5 makes step 6, the first after five silent steps: the reminder ends what it is sent,
  // a system message right after step 5's result.
  const first = messagesOf(requests[5]!);
  const [at] = remindersIn(requests[5]!);
  assert.equal(at, first.length - 1, "after the latest results");
  assert.deepEqual(first[at!], { role: "system", content: REMINDER });
  const before = first[at! - 1]!;
  assert.equal(before.role, "user");
  assert.ok(
    JSON.stringify(before.content).includes('"tool_use_id":"call_5"'),
    "it follows step 5's result",
  );
  // Every later request keeps it in the same place, everything before it unchanged, and gets no
  // second one: one per silent stretch.
  for (const request of requests.slice(6)) {
    assert.deepEqual(remindersIn(request), [at]);
    assert.deepEqual(
      messagesOf(request).slice(0, at! + 1),
      first,
      "an unchanged prefix, so the cache holds",
    );
  }
  assertNeverShown(events, snapshot);
});

test("A short job is never reminded", async () => {
  const { requests, events, snapshot } = await runJob({
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    steps: 4,
  });
  assert.equal(requests.length, 5);
  for (const request of requests) assert.deepEqual(remindersIn(request), []);
  assertNeverShown(events, snapshot);
});

test("A line from the model starts the count again: reminded five silent steps after it, and again after the next five once it has spoken", async () => {
  // Steps 1-4 silent, 5 says a line, 6-10 silent, 11 silent, 12 says a line, 13-17 silent.
  const { requests, events } = await runJob({
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    steps: 20,
    lines: [5, 12],
  });
  const firstReminded = requests.findIndex(
    (request) => remindersIn(request).length > 0,
  );
  assert.equal(firstReminded, 10, "the call after step 10, not after step 5");
  // The reminder follows step 10's result in every later request.
  const [first] = remindersIn(requests[10]!);
  assert.ok(
    JSON.stringify(messagesOf(requests[10]!)[first! - 1]).includes("call_10"),
  );
  for (const request of requests.slice(11, 17))
    assert.deepEqual(remindersIn(request), [first]);
  // After step 12's line, five more silent steps (13-17) earn a second one, after step 17.
  const second = remindersIn(requests[17]!);
  assert.equal(second.length, 2);
  assert.ok(
    JSON.stringify(messagesOf(requests[17]!)[second[1]! - 1]).includes(
      "call_17",
    ),
  );
  // The lines the model wrote are what the person sees, and only those: progress updates, on the
  // reasoning channel the apps draw as status lines.
  const streamed = events
    .filter((event) => event.type === "REASONING_MESSAGE_CONTENT")
    .map((event) => String(event.delta))
    .join("");
  assert.equal(streamed.split(LINE).length - 1, 2, "the model's two lines");
});

test("A Claude proxy that refuses a system message mid-thread: the job carries on, reminded in the person's turn", async () => {
  const refused: Turn = {
    status: 400,
    body: {
      type: "error",
      error: {
        type: "invalid_request_error",
        message:
          "messages.12.role: Input should be 'user' or 'assistant', not 'system'",
      },
    },
  };
  let step = 0;
  const provider = await fakeProvider((request) => {
    const midThread = messagesOf(request).some(
      (message) => message.role === "system",
    );
    if (midThread) return refused;
    step += 1;
    return step <= 7 ? claudeStep(step) : { text: "Done." };
  });
  try {
    await withEngine(
      { env: envFor("anthropic", provider.base) },
      async (base) => {
        let input = conversation({
          tools: [WEATHER_TOOL],
          forwardedProps: { openbotModel: { model: "claude-sonnet-5-5" } },
        });
        for (let runs = 0; runs < 10; runs += 1) {
          const result = await run(base, { ...input, runId: `run-${runs}` });
          assert.equal(result.events.at(-1)?.type, "RUN_FINISHED");
          const pending = pendingOf(result.events) ?? [];
          if (pending.length === 0) break;
          const snapshot = (await threadAfter(
            { ...input, runId: `run-${runs}` },
            result.events,
          )) as unknown as Record<string, unknown>[];
          input = {
            ...input,
            messages: [
              ...snapshot,
              ...pending.map((id) => ({
                id: `result-${id}`,
                role: "tool",
                toolCallId: id,
                content: "18C and dry",
              })),
            ],
          };
        }
      },
    );
    const refusals = provider.requests.filter((request) =>
      messagesOf(request).some((message) => message.role === "system"),
    );
    assert.equal(refusals.length, 1, "refused once, then asked the other way");
    const last = provider.requests.at(-1)!;
    assert.equal(remindersIn(last).length, 1);
    assert.ok(
      textOf(messagesOf(last)[remindersIn(last)[0]!]!.content).includes(
        REMINDER_IN_TURN,
      ),
    );
  } finally {
    await provider.close();
  }
});

test("Every model is reminded, in the form its provider takes: a system message to GPT, a note in the person's turn to Gemini and to a Claude without mid-thread system messages", async () => {
  const cases: [Provider, string, "system" | "turn"][] = [
    ["openai", "gpt-4.1", "system"],
    ["google", "gemini-3.1-pro-preview", "turn"],
    ["anthropic", "claude-sonnet-5", "turn"],
  ];
  for (const [provider, model, form] of cases) {
    const { requests, events, snapshot } = await runJob({
      provider,
      model,
      steps: 7,
    });
    for (const request of requests.slice(0, 5))
      assert.deepEqual(remindersIn(request), [], model);
    for (const request of requests.slice(5))
      assert.equal(remindersIn(request).length, 1, model);
    const sent = messagesOf(requests[5]!);
    const reminder = sent[remindersIn(requests[5]!)[0]!]!;
    if (form === "system") {
      assert.ok(
        reminder.role === "system" || reminder.role === "developer",
        `${model}: ${JSON.stringify(reminder)}`,
      );
      assert.equal(textOf(reminder.content), REMINDER, model);
    } else {
      assert.equal(reminder.role, "user", model);
      const words = reminder.parts
        ? textOf(reminder.parts)
        : textOf(reminder.content);
      assert.ok(words.includes(REMINDER_IN_TURN), model);
    }
    assertNeverShown(events, snapshot);
  }
});
