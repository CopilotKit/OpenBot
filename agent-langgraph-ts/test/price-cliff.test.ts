/**
 * No request of a long run is cut on the wire at a price cliff.
 *
 * Past a prompt size some providers bill every token of the whole request at a higher rate: xAI's
 * Grok 4 models from 200,000 prompt tokens, Claude Haiku 5.5 from 100,000 (`price_cliffs` in
 * shared/model-call-policy.json). Every route keeps Claude Code's rule (Codex's on GPT): Claude Code
 * compacts near 400K like every current native-1M model ("Current models with a native 1M window
 * compact near 400K tokens", code.claude.com/docs/en/model-config, read 12 Dec 2026), past a cliff
 * of 100,000 or 200,000. Where a run makes room is the model gateway's and the host's (harness round,
 * 15 Dec 2026), never this engine's, so what stays here is the wire: Anthropic is never asked to
 * clear, at a cliff or anywhere else.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { priceCliff, routePolicy } from "../../shared/model-call-policy.ts";
import { always, fakeProvider } from "./fake-provider.ts";
import { conversation, run, withEngine } from "./helpers.ts";
import { assertKeepsAllThinking } from "./kept-thinking.ts";

const HAIKU = "claude-haiku-5-5";

test("a Claude Haiku 5.5 run routed through the gateway, below its price cliff's window, is never asked to clear", async () => {
  // The cliff the table names for the model: what a clearing used to be held below.
  assert.ok(
    priceCliff(routePolicy("anthropic-api"), HAIKU)?.above_input_tokens,
  );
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
              openbotModel: { model: HAIKU },
              openbotModelRoute: { via: "anthropic", token: "run-token" },
              openbotContextWindow: 200_000,
            },
          }),
        ),
    );
    assert.equal(provider.requests.length, 1);
    assertKeepsAllThinking(provider.requests[0]!);
  } finally {
    await provider.close();
  }
});
