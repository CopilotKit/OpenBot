/**
 * A Responses API stream that fails part way is never ended quietly (src/failed-stream.ts).
 *
 * FOUND ON OPENBOT CLOUD, 2026-12-15: two ChatGPT-plan runs on this engine got `event:
 * response.failed` with `context_length_exceeded` part way through a streamed answer. The openai SDK
 * passes that event on as data and @langchain/openai skips it, so the answer ended empty with no
 * error: the run ended with no message, and the engine's own compaction for a conversation too long
 * for the model never ran. The answer here is OpenAI's, as the Cloud log kept it.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { inspect } from "node:util";
import { useRetryTiming } from "../src/retry.ts";
import { fakeProvider, type Responder, type Turn } from "./fake-provider.ts";
import { conversation, type Event, run, withEngine } from "./helpers.ts";

let restore: () => void;
before(() => {
  restore = useRetryTiming({ firstWaitMs: 1, longestWaitMs: 2 });
});
after(() => restore());

/** OpenAI's `response.failed` for an input past the model's window, as OpenBot Cloud logged it. */
const TOO_LONG: Turn = {
  streamEvent: "response.failed",
  streamError: {
    type: "response.failed",
    sequence_number: 1,
    response: {
      id: "resp_fake",
      object: "response",
      status: "failed",
      output: [],
      error: {
        code: "context_length_exceeded",
        message:
          "Your input exceeds the context window of this model. Please adjust your input and try again.",
      },
    },
  },
};

const SERVER_BROKE: Turn = {
  streamEvent: "response.failed",
  streamError: {
    type: "response.failed",
    sequence_number: 1,
    response: {
      id: "resp_fake",
      object: "response",
      status: "failed",
      output: [],
      error: { code: "server_error", message: "The model failed mid-stream." },
    },
  },
};

async function runOnResponses(respond: Responder) {
  const fake = await fakeProvider(respond);
  try {
    const result = await withEngine(
      {
        env: {
          BOT_PROVIDER: "openai",
          OPENAI_API_KEY: "sk-test",
          OPENAI_BASE_URL: `${fake.base}/v1`,
        },
      },
      (base) =>
        run(
          base,
          conversation({
            forwardedProps: { openbotModel: { model: "gpt-5.6-terra" } },
          }),
        ),
    );
    return { events: result.events, requests: fake.requests };
  } finally {
    await fake.close();
  }
}

function ending(events: Event[]): Event {
  const last = events.at(-1)!;
  assert.ok(
    last.type === "RUN_FINISHED" || last.type === "RUN_ERROR",
    inspect(last, { depth: 4 }),
  );
  return last;
}

function said(events: Event[]): string {
  return events
    .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
    .map((event) => String(event.delta))
    .join("");
}

test("A conversation too long for the model, said part way as response.failed, ends saying so: never a quiet, empty finish", async () => {
  const result = await runOnResponses(() => TOO_LONG);
  assert.ok(
    result.requests.every((request) => request.path.endsWith("/responses")),
    "on the Responses API",
  );
  const last = ending(result.events);
  assert.equal(last.type, "RUN_ERROR", "the run says it ended, and why");
  // The engine makes no room of its own: it ends with the provider's refusal, its own words and
  // status, as a stock AG-UI Bot's run does, and the room in front of every Bot reads them as too
  // long and makes room or says why it can't (errors.ts `ContextTooLongError`).
  assert.equal(last.code, "OPENBOT_MODEL_REFUSED");
  assert.match(
    String(last.message),
    /^Error code: 400 - Your input exceeds the context window of this model\./,
  );
});

test("A passing failure said part way as response.failed is asked again, and the run finishes", async () => {
  const result = await runOnResponses((_, index) =>
    index === 0 ? SERVER_BROKE : { text: "Pineapple." },
  );
  assert.equal(ending(result.events).type, "RUN_FINISHED");
  assert.equal(result.requests.length, 2, "asked again once");
  assert.match(said(result.events), /Pineapple\.$/);
});
