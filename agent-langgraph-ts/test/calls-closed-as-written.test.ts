/**
 * Each tool call the model writes is closed (TOOL_CALL_END) the moment its arguments are whole, while
 * the model is still writing the calls after it, so the caller can start running it at once.
 *
 * FOUND ON STAGING (PX-56, Opus 5.5, 16 Dec 2026): one answer wrote 34 email drafts, and this engine
 * closed none of them until the whole answer had ended, about 70 s after the first was written, so
 * none could start before then. Claude Code runs each tool as soon as its block has streamed (Claude
 * Code 2.1.154, "Streaming tool execution is now always enabled"), and Codex starts each call at its
 * `response.output_item.done`.
 *
 * Driven through the real AG-UI endpoint against a provider that speaks each API's real streaming
 * format (fake-provider.ts).
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { inspect } from "node:util";
import { useRetryTiming } from "../src/retry.ts";
import { type Call, fakeProvider, type Turn } from "./fake-provider.ts";
import { conversation, type Event, run, withEngine } from "./helpers.ts";

let restore: () => void;
before(() => {
  restore = useRetryTiming({ firstWaitMs: 1, longestWaitMs: 2 });
});
after(() => restore());

const DRAFT = {
  name: "create_draft",
  description: "Write an email draft.",
  parameters: {
    type: "object",
    properties: { to: { type: "string" }, body: { type: "string" } },
    required: ["to", "body"],
  },
};

/** Three drafts, the second much longer than the others, as one answer writes them. */
const DRAFTS: Call[] = [
  { id: "call_a", name: DRAFT.name, args: { to: "ana", body: "Hi Ana." } },
  {
    id: "call_b",
    name: DRAFT.name,
    args: { to: "ben", body: "Hi Ben. ".repeat(40) },
  },
  { id: "call_c", name: DRAFT.name, args: { to: "cy", body: "Hi Cy." } },
];

type Wire = "anthropic" | "responses" | "chat";

function envFor(wire: Wire, base: string): Record<string, string> {
  if (wire === "anthropic")
    return {
      BOT_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "sk-ant-test",
      ANTHROPIC_BASE_URL: base,
    };
  return {
    BOT_PROVIDER: "openai",
    // Chat Completions on gpt-5.2, the Responses API on gpt-5.6 (models.ts).
    BOT_MODEL: wire === "chat" ? "gpt-5.2" : "gpt-5.6-terra",
    OPENAI_API_KEY: "sk-test",
    OPENAI_BASE_URL: `${base}/v1`,
  };
}

async function answer(wire: Wire, turn: Turn) {
  const fake = await fakeProvider(() => turn);
  try {
    const result = await withEngine({ env: envFor(wire, fake.base) }, (base) =>
      run(base, conversation({ tools: [DRAFT] })),
    );
    return { events: result.events, requests: fake.requests.length };
  } finally {
    await fake.close();
  }
}

const at = (events: Event[], type: string, id: string) =>
  events.findIndex((event) => event.type === type && event.toolCallId === id);

const ends = (events: Event[], id: string) =>
  events.filter(
    (event) => event.type === "TOOL_CALL_END" && event.toolCallId === id,
  ).length;

for (const wire of ["anthropic", "responses"] as const) {
  test(`${wire}: a call is closed before the next one starts, and the run hands back every call in the order it was made`, async () => {
    const { events } = await answer(wire, { calls: DRAFTS });
    const shown = inspect(
      events.map((event) => `${event.type} ${event.toolCallId ?? ""}`),
    );
    assert.ok(
      at(events, "TOOL_CALL_END", "call_a") <
        at(events, "TOOL_CALL_START", "call_b"),
      `the first draft closed before the second began: ${shown}`,
    );
    assert.ok(
      at(events, "TOOL_CALL_END", "call_b") <
        at(events, "TOOL_CALL_START", "call_c"),
      `the second closed before the third began: ${shown}`,
    );
    for (const call of DRAFTS)
      assert.equal(ends(events, call.id), 1, `${call.id} closed once`);
    const last = events.at(-1)!;
    assert.equal(last.type, "RUN_FINISHED");
    assert.deepEqual(
      (last.outcome as { pendingToolCallIds?: string[] }).pendingToolCallIds,
      ["call_a", "call_b", "call_c"],
    );
    // No call's arguments go out after its end.
    for (const call of DRAFTS) {
      const end = at(events, "TOOL_CALL_END", call.id);
      assert.ok(
        !events
          .slice(end + 1)
          .some(
            (event) =>
              event.type === "TOOL_CALL_ARGS" && event.toolCallId === call.id,
          ),
        `${call.id}: nothing after its end`,
      );
    }
  });
}

test("chat completions, calls written side by side: a short call is closed while a longer one is still being written", async () => {
  const { events } = await answer("chat", { calls: DRAFTS });
  const lastOfLong = events.findLastIndex(
    (event) => event.type === "TOOL_CALL_ARGS" && event.toolCallId === "call_b",
  );
  assert.ok(
    at(events, "TOOL_CALL_END", "call_a") < lastOfLong,
    "the first draft closed while the long one was still being written",
  );
  for (const call of DRAFTS) assert.equal(ends(events, call.id), 1);
  assert.equal(events.at(-1)!.type, "RUN_FINISHED");
});

test("a stream that breaks after the first call is whole: the step ends at that call, the half-written one is left out, and the step is not asked again", async () => {
  /*
   * The caller may already be running the first call, so a new try that could write it a second time
   * is never made. As Claude Code does, the step keeps what it completed and the turn goes on from
   * that call's result (run.ts `endsAtFinishedCalls`): the half-written call is closed and taken out
   * by the run's snapshot, never run, and the run finishes with nothing for the person to press.
   */
  const { events, requests } = await answer("anthropic", {
    calls: DRAFTS,
    cut: "after-first-call",
  });
  assert.equal(requests, 1, "asked once, never again here");
  assert.equal(ends(events, "call_a"), 1, "the whole call stays closed");
  assert.ok(at(events, "TOOL_CALL_START", "call_b") >= 0, "the next began");
  assert.equal(
    events.filter((event) => event.type === "CUSTOM").length,
    0,
    "no reconnecting",
  );
  const last = events.at(-1)!;
  assert.equal(last.type, "RUN_FINISHED");
  assert.deepEqual(
    (last.outcome as { pendingToolCallIds?: string[] }).pendingToolCallIds,
    ["call_a"],
  );
});
