/**
 * A chat past a real model's window, on the LangGraph engine, against OpenAI's own answer: gpt-4o-mini
 * takes 128,000 tokens, and the chat is about 150,000. OpenAI refuses it in its own words, and the run
 * ends with those words and OpenAI's status, byte for byte, asked once: this engine makes no room of
 * its own (context-room.ts). The room in front of every Bot reads the window and the count from them
 * (shared/context-overflow.ts) and asks again cleared harder, as it does for a stock AG-UI Bot.
 *
 * OpenAI's refusal was recorded from its API once and is replayed by aimock
 * (test/fixtures/aimock/context-overflow-openai.json): no test calls OpenAI. To record it again,
 * outside CI (a refused request is not billed):
 *
 *   bun --env-file=.env scripts/record-model-fixtures.ts --provider openai --cwd agent-langgraph-ts \
 *     --fixture agent-langgraph-ts/test/fixtures/aimock/context-overflow-openai.json -- \
 *     node --import ./src/json-modules.ts --test test/context-overflow-openai.test.ts
 *
 * context-overflow.test.ts holds the same on refusals written by hand, for other providers.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readOverflow } from "../../shared/context-overflow.ts";
import { recorded } from "./aimock.ts";
import { conversation, run, withEngine } from "./helpers.ts";

function longChat(turns: number) {
  const base = conversation();
  const messages: Record<string, unknown>[] = [
    ...(base.messages as Record<string, unknown>[]).slice(0, 2),
  ];
  for (let n = 0; n < turns; n += 1) {
    const words: string[] = [];
    for (let i = 0; i < 4000; i += 1) words.push(`note${(i * 13 + n) % 997}`);
    messages.push(
      {
        id: `u${n}`,
        role: "user",
        content: `${n === 0 ? "Remember this: the project codename is ORCHID. " : ""}Meeting notes, part ${n}: ${words.join(" ")}`,
      },
      { id: `a${n}`, role: "assistant", content: `Noted part ${n}.` },
    );
  }
  messages.push({
    id: "latest",
    role: "user",
    content:
      "What is the project codename? Reply with the codename alone, in capitals.",
  });
  return conversation({
    messages,
    forwardedProps: { openbotModel: { model: "gpt-4o-mini" } },
  });
}

test("gpt-4o-mini, a chat past its 128,000 window: the run ends with OpenAI's own refusal, asked once, for the host to make room", async () => {
  const openai = await recorded("context-overflow-openai");
  try {
    const result = await withEngine(
      {
        env: {
          BOT_PROVIDER: "openai",
          OPENAI_API_KEY: "sk-aimock-replay",
          OPENAI_BASE_URL: `${openai.url}/v1`,
          COPILOTKIT_OPENAI_API: "chat",
        },
      },
      (base) => run(base, longChat(18)),
    );
    const end = result.events
      .filter((event) => event.type.startsWith("RUN_"))
      .at(-1);
    assert.equal(end?.type, "RUN_ERROR", JSON.stringify(end));
    assert.equal(end?.code, "OPENBOT_MODEL_REFUSED");
    assert.equal(
      end?.message,
      "Error code: 400 - This model's maximum context length is 128000 tokens. However, your messages resulted in 144440 tokens. Please reduce the length of the messages.",
    );
    // What the host reads from it: the window, and what the refused request came to.
    const overflow = readOverflow(String(end?.message));
    assert.equal(overflow?.limit, 128_000);
    assert.equal(overflow?.requested, 144_440);
    if (openai.mock) {
      const calls = openai.mock.getRequests();
      assert.equal(calls.length, 1, "asked once");
      assert.equal(calls[0]?.response.status, 400);
    }
  } finally {
    await openai.close();
  }
});
