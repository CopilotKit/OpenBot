/**
 * How a step with its tools off turns them off, by the route its model is reached by: OpenAI's own
 * address and a ChatGPT plan send tool_choice "none" with the same tools; Anthropic, a Claude plan,
 * Gemini and any address no row names keep the tool choice too, and the caller refuses any call
 * (shared/model-call-policy.json `tools.off_step`). A step its caller did not turn off is none of
 * this.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { toolsOffFor } from "../src/step-tools.ts";

const OFF = { openbotToolsOff: true };

test("tools off: tool_choice none on OpenAI's routes, the tool choice kept elsewhere", () => {
  assert.deepEqual(toolsOffFor(OFF, { provider: "openai", model: "gpt-6.1" }), {
    choiceNone: true,
  });
  assert.deepEqual(toolsOffFor(OFF, { via: "chatgpt-plan" }), {
    choiceNone: true,
  });
  assert.deepEqual(toolsOffFor(OFF, { via: "openai" }), { choiceNone: true });
  for (const how of [
    { via: "claude-plan" },
    { via: "anthropic" },
    { provider: "anthropic", model: "claude-opus-5-5" },
    { provider: "google", model: "gemini-4-pro" },
    { provider: "openai", baseUrl: "http://127.0.0.1:4010/v1", model: "x" },
  ])
    assert.deepEqual(toolsOffFor(OFF, how), { choiceNone: false });
});

test("a step its caller did not turn off is sent as it always was", () => {
  assert.equal(toolsOffFor({}, { provider: "openai" }), undefined);
});
