/**
 * PROGRESS REMINDERS HAVE ONE HOME: THE HOST. After five silent tool steps in a row, OpenBot's server
 * adds a note in the person's turn, right after the fifth step's results, for every Bot it runs over
 * AG-UI. This engine used to add its own copy too, so a Bot on it was reminded twice. Now it adds
 * none, on every provider, and passes the host's note through as it came.
 *
 * Driven as the server drives a long job: each step is a run of its own, whose call is handed back,
 * answered, and sent back with the whole thread. Read where it matters: the requests the provider
 * receives. Red before the engine's copy was taken out (the sixth request carried its note).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeProvider, type Recorded, type Turn } from "./fake-provider.ts";
import {
  conversation,
  pendingOf,
  run,
  threadAfter,
  WEATHER_TOOL,
  withEngine,
} from "./helpers.ts";

/** The words every progress reminder carries, the host's and the engine's old one alike. */
const HEARD = "hasn't heard from you";

/** The host's note, as OpenBot's server words it. */
const HOST_NOTE =
  "(A note from the app running this conversation, not a message from the person.) The person hasn't heard from you in a while: say in a few words what you're doing, then continue.";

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

/** A silent tool step: a call and no words. */
function silentStep(step: number): Turn {
  return {
    calls: [
      {
        id: `call_${step}`,
        name: "get_weather",
        args: { city: `City ${step}` },
      },
    ],
  };
}

/**
 * A job of `steps` silent tool steps, run to its answer the way the server runs it. Where `note` is
 * given, the caller adds it in the person's turn right after step `note.after`'s result, and keeps it
 * there on every later run, as the host does.
 */
async function runJob(job: {
  provider: Provider;
  model: string;
  steps: number;
  note?: { after: number; text: string };
}): Promise<Recorded[]> {
  const provider = await fakeProvider((_request, index) =>
    index < job.steps
      ? silentStep(index + 1)
      : { text: "All the cities are dry this weekend." },
  );
  try {
    await withEngine(
      { env: envFor(job.provider, provider.base) },
      async (base) => {
        let input = conversation({
          tools: [WEATHER_TOOL],
          forwardedProps: { openbotModel: { model: job.model } },
        });
        let noted = false;
        for (let runs = 0; runs <= job.steps; runs += 1) {
          const result = await run(base, { ...input, runId: `run-${runs}` });
          assert.equal(result.events.at(-1)?.type, "RUN_FINISHED");
          const pending = pendingOf(result.events) ?? [];
          if (pending.length === 0) break;
          const snapshot = (await threadAfter(
            { ...input, runId: `run-${runs}` },
            result.events,
          )) as unknown as Record<string, unknown>[];
          const results = pending.map((id) => ({
            id: `result-${id}`,
            role: "tool",
            toolCallId: id,
            content: "18C and dry",
          }));
          const addNote =
            !noted && job.note !== undefined && runs + 1 === job.note.after;
          input = {
            ...input,
            messages: [
              ...snapshot,
              ...results,
              ...(addNote
                ? [{ id: "host-note", role: "user", content: job.note!.text }]
                : []),
            ],
          };
          if (addNote) noted = true;
        }
      },
    );
    return provider.requests;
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

/** How many messages of a request carry a progress reminder. */
function remindersIn(request: Recorded): number {
  return messagesOf(request).filter((message) => {
    const parts = message.parts as Record<string, unknown>[] | undefined;
    const words = parts ? textOf(parts) : textOf(message.content);
    return words.includes(HEARD);
  }).length;
}

test("A silent 8-step job gets no progress reminder from the engine, on Claude, GPT and Gemini: the host sends it", async () => {
  const cases: [Provider, string][] = [
    ["anthropic", "claude-sonnet-5-5"],
    ["openai", "gpt-4.1"],
    ["google", "gemini-3.1-pro-preview"],
  ];
  for (const [provider, model] of cases) {
    const requests = await runJob({ provider, model, steps: 8 });
    assert.equal(requests.length, 9, `${model}: 8 steps and the answer`);
    for (const request of requests)
      assert.equal(remindersIn(request), 0, model);
  }
});

test("The host's note in the person's turn reaches the model once, after the fifth step's results, with nothing added beside it", async () => {
  const requests = await runJob({
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    steps: 8,
    note: { after: 5, text: HOST_NOTE },
  });
  assert.equal(requests.length, 9);
  for (const request of requests.slice(0, 5))
    assert.equal(remindersIn(request), 0);
  // Request 5 makes step 6: the note ends what it is sent, in the person's turn, after step 5's result.
  const sent = messagesOf(requests[5]!);
  assert.equal(remindersIn(requests[5]!), 1);
  const last = sent.at(-1)!;
  assert.equal(last.role, "user");
  assert.ok(textOf(last.content).includes(HOST_NOTE));
  assert.ok(
    sent.some((message) => message.role === "system") === false,
    "no system message mid-thread",
  );
  assert.ok(
    JSON.stringify(sent.slice(-2)).includes('"tool_use_id":"call_5"'),
    "it follows step 5's result",
  );
});
