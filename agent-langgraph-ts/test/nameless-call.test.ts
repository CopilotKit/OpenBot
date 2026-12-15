/**
 * A call the model streams with no name is never started.
 *
 * FOUND LIVE ON OPENBOT CLOUD, 1 December 2026: a Bot on this engine had a call named `""` kept in
 * its conversation, and every later turn in it was refused, by Claude (`messages.29.content.0.
 * tool_use.name: String should have at least 1 character`) and by Gemini (`function_response.name:
 * Name cannot be empty`). The engine started any call the stream left without a name under `""`.
 *
 * Driven through the real AG-UI endpoint against a provider that speaks each API's real streaming
 * format, with a step that makes a named call beside one with no name: only the named call is
 * started and handed back.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { always, fakeProvider } from "./fake-provider.ts";
import { conversation, pendingOf, run, withEngine } from "./helpers.ts";

const LOOKUP = {
  name: "lookup",
  description: "Look something up.",
  parameters: { type: "object", properties: { q: { type: "string" } } },
};

const STEP = {
  text: "Looking it up.",
  calls: [
    { id: "call_named", name: "lookup", args: { q: "Q3" } },
    { id: "call_nameless", name: "", args: { title: "Q3" } },
  ],
};

const providers = {
  "Anthropic Messages": (base: string) => ({
    BOT_PROVIDER: "anthropic",
    ANTHROPIC_API_KEY: "sk-ant-test",
    ANTHROPIC_BASE_URL: base,
  }),
  "OpenAI Chat Completions": (base: string) => ({
    BOT_PROVIDER: "openai",
    BOT_MODEL: "gpt-5.2",
    OPENAI_API_KEY: "sk-test",
    OPENAI_BASE_URL: `${base}/v1`,
  }),
};

for (const [wire, envFor] of Object.entries(providers)) {
  test(`${wire}: a call streamed with no name is not started; the named one beside it is`, async () => {
    const provider = await fakeProvider(always(STEP));
    try {
      const result = await withEngine({ env: envFor(provider.base) }, (base) =>
        run(base, conversation({ tools: [LOOKUP] })),
      );
      const starts = result.events.filter(
        (event) => event.type === "TOOL_CALL_START",
      );
      assert.deepEqual(
        starts.map((event) => event.toolCallName),
        ["lookup"],
        "only the named call is started",
      );
      assert.equal(result.events.at(-1)?.type, "RUN_FINISHED");
      assert.deepEqual(pendingOf(result.events), [
        String(starts[0]?.toolCallId),
      ]);
      assert.ok(
        !JSON.stringify(result.events).includes("call_nameless"),
        "nothing about the nameless call leaves the engine",
      );
    } finally {
      await provider.close();
    }
  });
}
