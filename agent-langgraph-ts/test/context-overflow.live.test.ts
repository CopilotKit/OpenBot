/**
 * A chat past a real model's window, on the LangGraph engine against OpenAI's real API: gpt-4o-mini
 * takes 128,000 tokens, and the chat is about 150,000. OpenAI refuses it in its own words, the engine
 * reads the window from them, summarizes the earlier turns with the same model, and the Bot answers
 * from the summary (shared/context-overflow.ts, shared/context-summary.ts).
 *
 * Runs only with OPENBOT_LIVE_OPENAI_KEY set (it spends a few cents: refused requests are not
 * billed); skipped otherwise. context-overflow.test.ts holds the same rule in CI without a key.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { conversation, run, withEngine } from "./helpers.ts";

const KEY = process.env.OPENBOT_LIVE_OPENAI_KEY?.trim();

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

test("Live: gpt-4o-mini, a chat past its 128,000 window, is summarized and answers", {
  skip: KEY ? false : "set OPENBOT_LIVE_OPENAI_KEY",
}, async () => {
  const warned: string[] = [];
  const result = await withEngine(
    {
      env: {
        BOT_PROVIDER: "openai",
        OPENAI_API_KEY: KEY ?? "",
        COPILOTKIT_OPENAI_API: "chat",
      },
      log: {
        warn: (line: unknown) => warned.push(String(line)),
        error: (line: unknown) => warned.push(String(line)),
      },
    },
    (base) => run(base, longChat(18)),
  );
  const end = result.events
    .filter((event) => event.type.startsWith("RUN_"))
    .at(-1);
  assert.equal(end?.type, "RUN_FINISHED", JSON.stringify(end));
  const said = result.events
    .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
    .map((event) => event.delta)
    .join("");
  assert.match(said, /ORCHID/);
  // Refused, then cleared harder with the window OpenAI named.
  assert.ok(
    warned.some((line) => line.includes('"limit":128000')),
    warned.join("\n"),
  );
});
