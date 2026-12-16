/**
 * OpenBot's own notes in the person's role never start a new turn.
 *
 * OpenBot sometimes adds a user-role message the person didn't write, right after a step's tool
 * results: a reminder to say a line, a nudge to carry on. Each is marked (shared/app-note.ts): its
 * metadata, its id, its text wrapped in `<system-reminder>` tags.
 *
 * FOUND ON A 300-PAGE TURN: read by role alone, a progress reminder mid-turn was "the person's latest
 * message", and the room that makes room for the turn started over at the note: the provider refused
 * the turn 62 times instead of once. The room lives with the host now, which reads the marks; this
 * engine keeps the marks whole on their way to the model, and never lets a note split a call from its
 * result.
 *
 * Driven through the real AG-UI endpoint against a provider that speaks OpenAI's real wire.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appNoteMetadata,
  appNoteText,
  isAppNote,
} from "../../shared/app-note.ts";
import { modelMessages } from "../src/history.ts";
import { fakeProvider } from "./fake-provider.ts";
import { conversation, run, withEngine } from "./helpers.ts";

const LOOKUP = {
  name: "lookup",
  description: "Look something up.",
  parameters: { type: "object", properties: { q: { type: "string" } } },
};
const OPENAI_MODEL = { model: "llama-4-maverick" };

/** A progress reminder as OpenBot sends one mid-turn: every mark it carries. */
const REMINDER = {
  id: "openbot-send-back:progress:t5",
  role: "user",
  content: appNoteText("Say a short line on how the task is going."),
  metadata: appNoteMetadata("progress-reminder"),
};

type Block = Record<string, unknown>;
/*
 * A note never sits between a call and its result: Anthropic and OpenAI refuse it, and Claude Code
 * keeps its reminders after a step's results. Read by role, the note used to end the call's turn, so
 * the call and its result were both dropped; now the pair stays whole and the note follows it.
 */
test("OpenBot's note between a call and its result is sent after the result, the pair kept whole", async () => {
  const base = conversation();
  const input = conversation({
    messages: [
      ...(base.messages as unknown[]).slice(0, 2),
      { id: "u1", role: "user", content: "Look it up." },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "lookup", arguments: '{"q":"x"}' },
          },
        ],
      },
      REMINDER,
      { id: "t1", role: "tool", toolCallId: "call_1", content: "found it" },
    ],
    tools: [LOOKUP],
  });
  // What the run's model is handed, in order.
  const thread = modelMessages(input.messages as never).filter(
    (message) => message.getType() !== "system",
  );
  assert.deepEqual(
    thread.map((message) => message.getType()),
    ["human", "ai", "tool", "human"],
  );
  assert.equal(thread[3]?.id, REMINDER.id);

  // And what the provider is sent, on its wire.
  const provider = await fakeProvider(() => ({ text: "ok" }));
  try {
    input.forwardedProps = { openbotModel: OPENAI_MODEL };
    await withEngine(
      {
        env: {
          BOT_PROVIDER: "openai",
          OPENAI_API_KEY: "sk-test",
          OPENAI_BASE_URL: `${provider.base}/v1`,
        },
      },
      (url) => run(url, input),
    );
    const sent = (provider.requests[0]!.body.messages as Block[]).filter(
      (message) => message.role !== "system",
    );
    assert.deepEqual(
      sent.map((message) => message.role),
      ["user", "assistant", "tool", "user"],
    );
    assert.equal(sent[2]?.tool_call_id, "call_1");
    // Still marked on the provider's wire, so the host's room and the model read it as OpenBot's.
    assert.ok(
      isAppNote({ role: "user", content: sent[3]?.content }),
      JSON.stringify(sent[3]),
    );
  } finally {
    await provider.close();
  }
});
