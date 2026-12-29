/**
 * A run on a model its listing gives no window for is never told to clear on the wire.
 *
 * FOUND ON STAGING, 12 DEC 2026: a ChatGPT-plan Bot on gpt-6.1-sol cleared its old tool results at
 * the unknown window's 100,000 input tokens, because OpenAI's model listing names no window, and
 * rewrote the history every few steps, each time a cache miss. Where the run makes room is no longer
 * this engine's to work out (harness round, 15 Dec 2026): compaction is the model gateway's, and
 * clearing the host's, each reading the shared table (`windows` in shared/model-call-policy.json).
 * What stays here is the wire: Anthropic is never asked to clear, whatever window the server names
 * or doesn't.
 */
import { test } from "node:test";
import { always, fakeProvider } from "./fake-provider.ts";
import { conversation, run, withEngine } from "./helpers.ts";
import { assertKeepsAllThinking } from "./kept-thinking.ts";

test("Anthropic is never told to clear a Claude Sonnet 5.5 run routed through the gateway, when the server names no window", async () => {
  const provider = await fakeProvider(always({ text: "Done." }));
  try {
    await withEngine(
      {
        env: {
          OPENBOT_MODEL_GATEWAY_URL: `${provider.base}/api/model-provider`,
        },
      },
      (base) =>
        run(
          base,
          conversation({
            forwardedProps: {
              openbotModel: { model: "claude-sonnet-5-5" },
              openbotModelRoute: { via: "anthropic", token: "run-token" },
            },
          }),
        ),
    );
    // Claude Code's one edit, every earlier thought kept; never a clearing.
    assertKeepsAllThinking(provider.requests[0]!);
  } finally {
    await provider.close();
  }
});
