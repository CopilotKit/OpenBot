/**
 * An answer that reaches its output limit is recovered by the engine itself, the way Claude Code does
 * it (shared/output-limit.ts, src/output-limit.ts): sent once more with the model's largest answer
 * where a smaller one was asked for, then carried on with a hidden note up to three times, its words
 * joined in the one message the person is reading. A call the cap cut off part way is never handed
 * back to be run. The person is told only once every try is used up.
 *
 * Before: the run ended at the first capped answer as if it were whole. A reply stopped mid-sentence
 * and looked finished, and a cut-off call went back to the caller with what parsed of its arguments.
 *
 * The first two tests replay OpenAI's own answers at a deliberately small cap (BOT_MAX_OUTPUT_TOKENS,
 * the operator's cap, which like Claude Code's CLAUDE_CODE_MAX_OUTPUT_TOKENS is never sent larger),
 * recorded from its API once (test/fixtures/aimock/output-limit-openai-{text,call}.json). To record
 * one again, outside CI (a cent):
 *
 *   bun --env-file=.env scripts/record-model-fixtures.ts --provider openai --cwd agent-langgraph-ts \
 *     --fixture agent-langgraph-ts/test/fixtures/aimock/output-limit-openai-text.json -- \
 *     node --import ./src/json-modules.ts --test --test-name-pattern="OpenAI: a long" \
 *     test/output-limit.test.ts
 *
 * and the same with `-call.json` and `--test-name-pattern="OpenAI: a call"`. aimock's recorder
 * keeps no finish reason, so after recording, the first answer of each gets back the one OpenAI sent
 * it, `"finishReason": "length"`, by hand: its `completion_tokens` equal the cap.
 *
 * What the recording showed of gpt-4o-mini (14 Dec 2026): after the carry-on note it carried on the
 * list, but began again at the line it was cut in ("15. The ocean is home" then "15. The ocean is
 * home to various ecosystems…"), and after a cut-off call it made a smaller, whole one (10 facts).
 *
 * The others are answered by aimock on each provider's real wire, with the stop that provider sends at
 * its cap (aimock writes `finishReason: "length"` as Anthropic's `max_tokens`).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { LLMock } from "@copilotkit/aimock";
import { appNoteText } from "../../shared/app-note.ts";
import {
  CARRY_ON,
  CARRY_ON_UNSAID,
  OUTPUT_LIMIT_MESSAGE,
} from "../../shared/output-limit.ts";
import { recorded } from "./aimock.ts";
import {
  conversation,
  type Event,
  pendingOf,
  quietLog,
  run,
  threadAfter,
  withEngine,
} from "./helpers.ts";

const CAP = 300;

const openaiEnv = (url: string) => ({
  BOT_PROVIDER: "openai",
  OPENAI_API_KEY: "sk-aimock-replay",
  OPENAI_BASE_URL: `${url}/v1`,
  COPILOTKIT_OPENAI_API: "chat",
  BOT_MAX_OUTPUT_TOKENS: String(CAP),
});

const ask = (content: string, overrides: Record<string, unknown> = {}) =>
  conversation({
    messages: [
      {
        id: "standing-role:test-bot",
        role: "system",
        content: "You are Test Bot.",
      },
      { id: "u1", role: "user", content },
    ],
    forwardedProps: { openbotModel: { model: "gpt-4o-mini" } },
    ...overrides,
  });

const ofType = (events: Event[], type: string) =>
  events.filter((event) => event.type === type);

const words = (events: Event[]) =>
  ofType(events, "TEXT_MESSAGE_CONTENT")
    .map((event) => String(event.delta))
    .join("");

const runEnd = (events: Event[]) =>
  events.filter((event) => event.type.startsWith("RUN_")).at(-1)!;

/** What each request the provider got was sent: its body as the client sent it. */
type Sent = {
  max_tokens?: number;
  max_completion_tokens?: number;
  messages?: { role: string; content: unknown }[];
};
const sentBodies = (mock: LLMock | undefined): Sent[] =>
  (mock?.getRequests() ?? []).map(
    (entry) => (entry.requestBody ?? entry.body) as Sent,
  );

const text = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => (part as { text?: string }).text ?? "").join("")
      : "";

/** Every call a run handed back, with the arguments it streamed for it. */
function handedBack(events: Event[]): { id: string; args: string }[] {
  const pending = new Set(pendingOf(events) ?? []);
  return [...pending].map((id) => ({
    id,
    args: ofType(events, "TOOL_CALL_ARGS")
      .filter((event) => event.toolCallId === id)
      .map((event) => String(event.delta))
      .join(""),
  }));
}

test("OpenAI: a long answer cut off at its cap carries on by itself, in the one message the person reads", async () => {
  const openai = await recorded("output-limit-openai-text");
  try {
    const input = ask(
      "Write a numbered list of 20 short facts about the ocean, one sentence each. No introduction.",
    );
    const result = await withEngine(
      { env: openaiEnv(openai.url), log: quietLog },
      (base) => run(base, input),
    );
    assert.equal(runEnd(result.events).type, "RUN_FINISHED");
    // One message, opened once and closed once, with every try's words in it.
    assert.equal(ofType(result.events, "TEXT_MESSAGE_START").length, 1);
    assert.equal(ofType(result.events, "TEXT_MESSAGE_END").length, 1);
    const thread = await threadAfter(input, result.events);
    const answer = thread.at(-1);
    assert.equal(answer?.role, "assistant");
    assert.equal(answer?.content, words(result.events));
    if (openai.mock) {
      const sent = sentBodies(openai.mock);
      assert.ok(sent.length >= 2, `asked again after the cap: ${sent.length}`);
      // The operator's cap is never sent larger, as Claude Code keeps a cap the person set.
      for (const body of sent)
        assert.equal(body.max_tokens ?? body.max_completion_tokens, CAP);
      // A try after the cap is sent the words so far as the Bot's own, then the carry-on note.
      const second = sent[1]?.messages ?? [];
      assert.equal(second.at(-1)?.role, "user");
      // As OpenBot's own note, never the person's turn (shared/app-note.ts).
      assert.equal(text(second.at(-1)?.content), appNoteText(CARRY_ON));
      assert.equal(second.at(-2)?.role, "assistant");
      assert.ok(text(second.at(-2)?.content).length > 0);
      assert.ok(
        openai.mock
          .getRequests()
          .every((entry) => entry.response.status !== 503),
        "every call matches a recorded answer",
      );
    }
  } finally {
    await openai.close();
  }
});

const SAVE_TOOL = {
  name: "save_document",
  description: "Save a document with a title and a body.",
  parameters: {
    type: "object",
    properties: { title: { type: "string" }, body: { type: "string" } },
    required: ["title", "body"],
  },
};

test("OpenAI: a call the cap cut off part way is never handed back to be run", async () => {
  const openai = await recorded("output-limit-openai-call");
  try {
    const input = ask(
      "Save a document titled 'Ocean facts' whose body is 30 numbered facts about the ocean, one sentence each. Call save_document right away, with no words before it.",
      { tools: [SAVE_TOOL] },
    );
    const result = await withEngine(
      { env: openaiEnv(openai.url), log: quietLog },
      (base) => run(base, input),
    );
    const end = runEnd(result.events);
    // Whatever the model then did, nothing handed back is a call with arguments cut short.
    for (const call of handedBack(result.events))
      assert.doesNotThrow(() => JSON.parse(call.args), call.args);
    // The cut-off call was started on the stream, so the run takes it back out of the thread.
    assert.equal(ofType(result.events, "MESSAGES_SNAPSHOT").length, 1);
    const thread = await threadAfter(input, result.events);
    for (const message of thread)
      for (const call of (
        message as { toolCalls?: { function: { arguments: string } }[] }
      ).toolCalls ?? [])
        assert.doesNotThrow(() => JSON.parse(call.function.arguments));
    if (end.type === "RUN_ERROR")
      assert.equal(end.message, OUTPUT_LIMIT_MESSAGE);
    if (openai.mock) {
      const sent = sentBodies(openai.mock);
      assert.ok(sent.length >= 2, `asked again after the cap: ${sent.length}`);
      // Nothing of the answer reached the person (only a call, cut off and left out): the note that
      // says so. (Its reply was recorded to the earlier note, the same ask in other words.)
      assert.equal(
        text(sent[1]?.messages?.at(-1)?.content),
        appNoteText(CARRY_ON_UNSAID),
      );
    }
  } finally {
    await openai.close();
  }
});

test("Claude's wire, a model the table doesn't list: capped at 32,000, sent once more at 128,000, and its words carried on", async () => {
  const mock = new LLMock({ port: 0, strict: true, logLevel: "silent" });
  mock.on(
    { userMessage: "Write the report." },
    { content: "The first half of the report, ", finishReason: "length" },
  );
  mock.on(
    { userMessage: CARRY_ON },
    { content: "and the second half.", finishReason: "stop" },
  );
  await mock.start();
  try {
    const input = ask("Write the report.", {
      forwardedProps: { openbotModel: { model: "glm-5.1" } },
    });
    const result = await withEngine(
      {
        env: {
          BOT_PROVIDER: "anthropic",
          ANTHROPIC_API_KEY: "sk-ant-aimock",
          ANTHROPIC_BASE_URL: mock.url,
        },
        log: quietLog,
      },
      (base) => run(base, input),
    );
    assert.equal(runEnd(result.events).type, "RUN_FINISHED");
    assert.equal(
      words(result.events),
      "The first half of the report, and the second half.",
    );
    assert.equal(ofType(result.events, "TEXT_MESSAGE_START").length, 1);
    assert.equal(ofType(result.events, "TEXT_MESSAGE_END").length, 1);
    const thread = await threadAfter(input, result.events);
    assert.equal(
      thread.at(-1)?.content,
      "The first half of the report, and the second half.",
    );
    assert.deepEqual(
      sentBodies(mock).map((body) => body.max_tokens),
      [32000, 128000],
    );
  } finally {
    await mock.stop();
  }
});

// Found live on Claude Opus 5.5, 15 Dec 2026: a step that spent its whole cap thinking was told its
// words were on the person's screen, and opened with "There's no earlier reply on my end".
test("Claude that spends its whole cap thinking is told nothing reached the person, and writes its answer", async () => {
  const mock = new LLMock({ port: 0, strict: true, logLevel: "silent" });
  mock.on(
    { userMessage: "List the twelve facts." },
    // Thinking only, its text empty as Claude 5.5 sends it: nothing the person reads (a thinking
    // block with text would be a progress update, shown as the step's words).
    {
      content: "",
      reasoningSignature: "thinking-only-signature",
      finishReason: "length",
    },
  );
  mock.on(
    { userMessage: CARRY_ON_UNSAID },
    { content: "1. One.\n2. Two.", finishReason: "stop" },
  );
  await mock.start();
  try {
    const input = ask("List the twelve facts.", {
      forwardedProps: { openbotModel: { model: "claude-opus-5-5" } },
    });
    const result = await withEngine(
      {
        env: {
          BOT_PROVIDER: "anthropic",
          ANTHROPIC_API_KEY: "sk-ant-aimock",
          ANTHROPIC_BASE_URL: mock.url,
        },
        log: quietLog,
      },
      (base) => run(base, input),
    );
    assert.equal(runEnd(result.events).type, "RUN_FINISHED");
    assert.equal(words(result.events), "1. One.\n2. Two.");
    assert.equal(ofType(result.events, "TEXT_MESSAGE_START").length, 1);
    const sent = sentBodies(mock);
    assert.equal(sent.length, 2);
    // Already asked for the model's largest answer, so carried on at once, with the note that fits.
    assert.deepEqual(
      sent.map((body) => body.max_tokens),
      [128000, 128000],
    );
    assert.equal(
      text(sent[1]?.messages?.at(-1)?.content),
      appNoteText(CARRY_ON_UNSAID),
    );
  } finally {
    await mock.stop();
  }
});

test("A Claude model is asked for its own largest answer: 128,000 tokens on a fifth-generation Claude, 64,000 on Haiku 4.5", async () => {
  const mock = new LLMock({ port: 0, strict: true, logLevel: "silent" });
  mock.on({ userMessage: "Hello." }, { content: "Hi.", finishReason: "stop" });
  await mock.start();
  try {
    for (const [model, cap] of [
      ["claude-opus-5-5", 128000],
      ["claude-haiku-4-5", 64000],
    ] as const) {
      await withEngine(
        {
          env: {
            BOT_PROVIDER: "anthropic",
            ANTHROPIC_API_KEY: "sk-ant-aimock",
            ANTHROPIC_BASE_URL: mock.url,
          },
          log: quietLog,
        },
        (base) =>
          run(
            base,
            ask("Hello.", { forwardedProps: { openbotModel: { model } } }),
          ),
      );
      assert.equal(sentBodies(mock).at(-1)?.max_tokens, cap, model);
    }
  } finally {
    await mock.stop();
  }
});

test("Every try used up: four capped answers, then the run says so in its own words, the words so far still on screen", async () => {
  const mock = new LLMock({ port: 0, strict: true, logLevel: "silent" });
  mock.on(
    { userMessage: "Write everything." },
    { content: "Part one. ", finishReason: "length" },
  );
  mock.on(
    { userMessage: CARRY_ON },
    { content: "More. ", finishReason: "length" },
  );
  await mock.start();
  try {
    const result = await withEngine(
      { env: openaiEnv(mock.url), log: quietLog },
      (base) => run(base, ask("Write everything.")),
    );
    const end = runEnd(result.events);
    assert.equal(end.type, "RUN_ERROR");
    assert.equal(end.message, OUTPUT_LIMIT_MESSAGE);
    assert.equal(end.code, undefined);
    // The first answer and three carry-ons: Claude Code's three notes, never a fourth.
    assert.equal(sentBodies(mock).length, 4);
    assert.equal(words(result.events), "Part one. More. More. More. ");
  } finally {
    await mock.stop();
  }
});
