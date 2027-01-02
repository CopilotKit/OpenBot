/**
 * A LINE THE MODEL MARKS AS ABOUT ITS WORK IS A PROGRESS LINE, NEVER THE BOT'S ANSWER. OpenAI's
 * Responses API marks each assistant message `phase: "commentary"` (an update while it works, such as
 * the preamble before a call) or `"final_answer"` (developers.openai.com/api/docs/guides/reasoning,
 * "phase parameter"). Seen in real use on GPT-6.3 Astra: the Bot's reply opened with the line below,
 * written while it worked, before its answer. Claude's same lines come as progress updates and go to
 * the turn's fold; so now do GPT's (shared/progress-update.ts `isWorkingPhase`).
 *
 * Read where it matters: the AG-UI events the run streams, the thread @ag-ui/client builds from them,
 * and what the provider is sent on the next step.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "@ag-ui/client";
import { fakeProvider, type Responder } from "./fake-provider.ts";
import {
  conversation,
  type Event,
  run,
  threadAfter,
  WEATHER_TOOL,
  withEngine,
} from "./helpers.ts";

/** The line a GPT Bot's reply opened with, as it was shown to the person. */
const WORKING =
  "The pricing thread changed course: the team skipped the proposed A/B test. I'll separate decisions like that from updates that don't identify who approved them.";
const ANSWER =
  "8 decisions in #openbot-general from Dec 25 to Jan 1, each with who made it and a link.";

const props = {
  openbotModel: { model: "gpt-6.3-astra", reasoningEffort: "high" },
  openbotModelRoute: { via: "openai", token: "token-run" },
};
const ask = () =>
  conversation({ tools: [WEATHER_TOOL], forwardedProps: props });
const env = (base: string) => ({
  BOT_PROVIDER: "openai",
  OPENAI_API_KEY: "sk-test",
  OPENBOT_MODEL_GATEWAY_URL: base,
});

const said = (events: Event[], kind: "TEXT" | "REASONING") =>
  events
    .filter((event) => event.type === `${kind}_MESSAGE_CONTENT`)
    .map((event) => String(event.delta))
    .join("");

const call = { id: "c1", name: "get_weather", args: { city: "Lima" } };

test("A line GPT marks as commentary is a progress line before its call, never the Bot's words; the answer after it is", async () => {
  const respond: Responder = (_, index) =>
    index === 0
      ? {
          reasoning: [{ id: "rs_1", encrypted: "enc-1" }],
          commentary: WORKING,
          calls: [call],
        }
      : {
          reasoning: [{ id: "rs_2", encrypted: "enc-2" }],
          text: ANSWER,
          phase: "final_answer",
        };
  const provider = await fakeProvider(respond);
  try {
    const first = ask();
    const { step, answer } = await withEngine(
      { env: env(provider.base) },
      async (base) => {
        const step = await run(base, first);
        const thread = await threadAfter(first, step.events);
        const answer = await run(base, {
          ...first,
          runId: "run-2",
          messages: [
            ...thread,
            {
              id: "result-c1",
              role: "tool",
              toolCallId: "c1",
              content: '{"decisions":8}',
            },
          ],
        });
        return { step: { ...step, thread }, answer };
      },
    );

    // The working line: a status line on the reasoning channel, whole, before the call it introduces.
    assert.equal(
      said(step.events, "TEXT"),
      "",
      "nothing said as the Bot's words",
    );
    assert.equal(said(step.events, "REASONING"), WORKING);
    const at = (type: string) =>
      step.events.findIndex((event) => event.type === type);
    assert.ok(at("REASONING_END") < at("TOOL_CALL_START"));
    const thread = step.thread as (Message & { content?: unknown })[];
    assert.equal(
      thread.find((message) => message.role === "reasoning")?.content,
      WORKING,
    );
    const stepMessage = thread.at(-1)!;
    assert.equal(stepMessage.role, "assistant");
    assert.ok(!stepMessage.content, "the step has no words of its own");

    // The answer: the Bot's words, and nothing of the working line in them.
    assert.equal(said(answer.events, "TEXT"), ANSWER);
    assert.equal(answer.events.at(-1)!.type, "RUN_FINISHED");

    // The model is sent its line back as it wrote it, marked as commentary, after its reasoning and
    // before its call, so the provider reads the history it wrote.
    const input = provider.requests[1]!.body.input as Record<string, unknown>[];
    const before = input
      .filter(
        (item) =>
          item.type === "reasoning" ||
          item.type === "function_call" ||
          (item.type === "message" && item.role === "assistant"),
      )
      .map((item) =>
        item.type === "message"
          ? `${String(item.phase)}:${JSON.stringify(item.content)}`
          : String(item.type),
      );
    // The step's items, after the conversation's earlier answer.
    assert.deepEqual(before.slice(-3), [
      "reasoning",
      `commentary:${JSON.stringify([{ type: "output_text", text: WORKING, annotations: [] }])}`,
      "function_call",
    ]);
  } finally {
    await provider.close();
  }
});

test("A step that ends the turn with only a commentary line says it as its words, so no turn ends silent", async () => {
  const provider = await fakeProvider(() => ({
    reasoning: [{ id: "rs_1", encrypted: "enc-1" }],
    commentary: WORKING,
  }));
  try {
    const result = await withEngine({ env: env(provider.base) }, (base) =>
      run(base, ask()),
    );
    assert.equal(said(result.events, "TEXT"), WORKING);
    assert.equal(said(result.events, "REASONING"), "");
    assert.equal(result.events.at(-1)!.type, "RUN_FINISHED");
  } finally {
    await provider.close();
  }
});

test("Words GPT does not mark as commentary stay the Bot's words, as before", async () => {
  const provider = await fakeProvider(() => ({
    reasoning: [{ id: "rs_1", encrypted: "enc-1" }],
    text: ANSWER,
    calls: [call],
  }));
  try {
    const result = await withEngine({ env: env(provider.base) }, (base) =>
      run(base, ask()),
    );
    assert.equal(said(result.events, "TEXT"), ANSWER);
    assert.equal(said(result.events, "REASONING"), "");
  } finally {
    await provider.close();
  }
});
