/**
 * OpenBot's own notes in the person's role never start a new turn.
 *
 * OpenBot sometimes adds a user-role message the person didn't write, right after a step's tool
 * results: a reminder to say a line, a nudge to carry on. Each is marked (shared/app-note.ts): its
 * metadata, its id, its text wrapped in `<system-reminder>` tags.
 *
 * FOUND ON A 300-PAGE TURN: read by role alone, a progress reminder mid-turn was "the person's latest
 * message". The turn's level, kept under the person's message after the provider refused the turn as
 * too long, no longer matched, and a trailing user message read as a new turn, so every run started
 * at stage 0 again: the provider refused the turn 62 times instead of once.
 *
 * Driven through the real AG-UI endpoint against a provider that speaks OpenAI's real wire, with the
 * engine's own room and the shared rule.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { appNoteMetadata, appNoteText } from "../../shared/app-note.ts";
import {
  CONTEXT_ROOM_EVENT,
  CONTEXT_ROOM_PROP,
  type ForwardedRoom,
  isRoomNote,
  readRoomReport,
  turnOf,
} from "../../shared/context-room.ts";
import { forgetLearned } from "../../shared/learned-window.ts";
import { entriesOf } from "../src/context-room.ts";
import { modelMessages } from "../src/history.ts";
import { fakeProvider, type Recorded, type Turn } from "./fake-provider.ts";
import { conversation, type Event, run, withEngine } from "./helpers.ts";

const RESULTS = 60;
const RESULT_CHARS = 8_000;
const LOOKUP = {
  name: "lookup",
  description: "Look something up.",
  parameters: { type: "object", properties: { q: { type: "string" } } },
};
const OPENAI_MODEL = { model: "llama-4-maverick" };

const resultBody = (i: number) =>
  `RESULT_${i}_START ${"lorem ipsum dolor sit amet ".repeat(400)}`.slice(
    0,
    RESULT_CHARS,
  );

/** A progress reminder as OpenBot sends one mid-turn: every mark it carries. */
const REMINDER = {
  id: "openbot-send-back:progress:t5",
  role: "user",
  content: appNoteText("Say a short line on how the task is going."),
  metadata: appNoteMetadata("progress-reminder"),
};

/**
 * 60 earlier steps of one call each, past every trigger, then the person's latest message `u2` and
 * one step after it, answered; with `note`, OpenBot's reminder right after that step's result.
 */
function longTurn(note?: Record<string, unknown>) {
  const messages: Record<string, unknown>[] = [
    { id: "u1", role: "user", content: "Start the long task." },
  ];
  const step = (id: string, call: string, i: number) => {
    messages.push({
      id,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: call,
          type: "function",
          function: { name: "lookup", arguments: JSON.stringify({ q: call }) },
        },
      ],
    });
    messages.push({
      id: `t-${call}`,
      role: "tool",
      toolCallId: call,
      content: resultBody(i),
    });
  };
  for (let i = 0; i < RESULTS; i += 1) step(`a${i}`, `call_${i}`, i);
  messages.push({ id: "u2", role: "user", content: "Keep going." });
  step("a-last", `call_${RESULTS}`, RESULTS);
  if (note) messages.push(note);
  const base = conversation();
  return conversation({
    messages: [...(base.messages as unknown[]).slice(0, 2), ...messages],
    tools: [LOOKUP],
  });
}

const forwarded = (room: ForwardedRoom) => ({
  openbotModel: OPENAI_MODEL,
  [CONTEXT_ROOM_PROP]: room,
});

type Block = Record<string, unknown>;
/** The tool results a request carried, by call id. */
function sentResults(body: Record<string, unknown>): Map<string, string> {
  const out = new Map<string, string>();
  for (const message of body.messages as Block[])
    if (message.role === "tool")
      out.set(String(message.tool_call_id), String(message.content));
  return out;
}
const notesIn = (body: Record<string, unknown>) =>
  [...sentResults(body).values()].filter(isRoomNote).length;

const reports = (events: Event[]) =>
  events
    .filter(
      (event) => event.type === "CUSTOM" && event.name === CONTEXT_ROOM_EVENT,
    )
    .map((event) => readRoomReport(event.value));

/** A provider behind a window: over it (three characters a token), OpenAI's refusal. */
function behindWindow(window: number) {
  return (request: Recorded): Turn => {
    const tokens = Math.ceil(JSON.stringify(request.body).length / 3);
    return tokens > window
      ? {
          status: 400,
          body: {
            error: {
              message: `This model's maximum context length is ${window} tokens. However, your messages resulted in ${tokens} tokens. Please reduce the length of the messages.`,
              type: "invalid_request_error",
              param: "messages",
              code: "context_length_exceeded",
            },
          },
        }
      : { text: "ok" };
  };
}

test("OpenBot's note after a step's results is not the person's turn", () => {
  const thread = modelMessages(longTurn(REMINDER).messages as never).filter(
    (message) => message.getType() !== "system",
  );
  assert.equal(turnOf(entriesOf(thread)), "u2");
  // Any one mark is enough: the text alone, as a framework that drops ids and metadata leaves it.
  const textOnly = modelMessages(
    longTurn({ id: "rewritten", role: "user", content: REMINDER.content })
      .messages as never,
  ).filter((message) => message.getType() !== "system");
  assert.equal(turnOf(entriesOf(textOnly)), "u2");
});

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
  } finally {
    await provider.close();
  }
});

test("A turn's level carries past OpenBot's note: not refused first, and made room in as without it", async () => {
  const provider = await fakeProvider(behindWindow(40_000));
  try {
    await withEngine(
      {
        env: {
          BOT_PROVIDER: "openai",
          OPENAI_API_KEY: "sk-test",
          OPENAI_BASE_URL: `${provider.base}/v1`,
        },
      },
      async (base) => {
        // The turn is refused once as too long; the level it reached is handed back for the turn.
        const first = longTurn();
        first.threadId = "thread-note";
        first.forwardedProps = forwarded({ held: { v: 1, cleared: [] } });
        const result = await run(base, first);
        assert.equal(result.events.at(-1)!.type, "RUN_FINISHED");
        assert.equal(provider.requests.length, 2, "refused once, then fitted");
        const level = reports(result.events).find(
          (report) => report?.level,
        )?.level;
        assert.ok(level && level.stage >= 1, JSON.stringify(level));
        const kept: ForwardedRoom = {
          held: { v: 1, cleared: [], level: { turn: "u2", ...level } },
        };

        // The same turn without a note, then with OpenBot's reminder after the latest results.
        forgetLearned();
        const plain = longTurn();
        plain.threadId = "thread-note";
        plain.runId = "run-plain";
        plain.forwardedProps = forwarded(kept);
        await run(base, plain);
        assert.equal(provider.requests.length, 3, "not refused first");
        const withoutNote = provider.requests[2]!.body;

        forgetLearned();
        const noted = longTurn(REMINDER);
        noted.threadId = "thread-note";
        noted.runId = "run-noted";
        noted.forwardedProps = forwarded(kept);
        const carried = await run(base, noted);
        assert.equal(carried.events.at(-1)!.type, "RUN_FINISHED");
        assert.equal(
          provider.requests.length,
          4,
          "with the note too: not refused first",
        );
        const withNote = provider.requests[3]!.body;
        assert.ok(notesIn(withNote) > 0, "cleared harder");
        // The room makes the same room as without the note: the same results sent, cleared alike.
        assert.deepEqual(
          [...sentResults(withNote).keys()],
          [...sentResults(withoutNote).keys()],
        );
        assert.equal(notesIn(withNote), notesIn(withoutNote));
      },
    );
  } finally {
    await provider.close();
  }
});
