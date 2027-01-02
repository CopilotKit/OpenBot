import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { HttpAgent } from "@ag-ui/client";
import {
  type SendSurface,
  type UnsentFailure,
  unsentSentence,
} from "@openbot/shared/unsent-words";
import {
  answerLine,
  serverSentence,
  unsentNotice,
  unsentSaid,
} from "@/lib/channels/unsent";
import { ClientError, NoAnswerError } from "@/lib/client";
import { failedRunReason, stoppedReason } from "@/lib/copilot/stopped-turn";
import { answerFailure } from "@/lib/copilot/use-send-answer";
import { failureOf } from "@/lib/load-failure";

// It starts a server and runs the real AG-UI HTTP agent against it.
setDefaultTimeout(15_000);

/**
 * ONE SENTENCE FOR EACH KIND OF SEND FAILURE, READ FROM WHAT EVERY SCREEN DRAWS.
 *
 * SEEN IN REAL USE: the same server error on a send said "Something went wrong, so your message
 * wasn't sent. Try again, or ask an admin if it keeps happening." in a Bot's main chat, in Chromium
 * and WebKit, and "Your message wasn't sent. Try again." in Home and a group. The rule every send
 * goes through (shared/unsent-words.ts) and a guard that every screen calls it were both there: the
 * main chat called it for a refusal with the server's sentence, and kept a sentence of its own, in the
 * chat's map of failure words, for OpenBot failing itself. A guard on code paths can't see that.
 *
 * So this reads the words. For each kind of failure, it makes the failure as each way of sending
 * meets it (a run over AG-UI's HTTP agent and over the backend's own client, the app's API client
 * for a group, a subthread, a dock reply and Home), in a browser tab and in OpenBot Desktop's
 * window, and asks each screen's own function what it draws. Every screen must draw the one sentence
 * the shared rule gives that kind. OpenBot Mobile's sends are held to the same rule's sentences by
 * its real client (mobile/tests/generated-client.test.ts), and its copy of the rule is this one word
 * for word (the shared copy test).
 */

/** What the test server answers next. */
let answer = { status: 500, body: "", type: "application/json" };
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () =>
    new Response(answer.body, {
      status: answer.status,
      headers: { "content-type": answer.type },
    }),
});
afterAll(() => server.stop(true));

/** The error the real AG-UI HTTP agent fails a run with (a Bot's main chat on one computer). */
async function overHttp(status: number, body: string, type: string) {
  answer = { status, body, type };
  const agent = new HttpAgent({ url: `http://127.0.0.1:${server.port}/run` });
  try {
    await agent.runAgent();
  } catch (error) {
    return error;
  }
  throw new Error(`a ${status} did not fail the run`);
}

/** The same answer as the backend's own client reports a run it refused (`@copilotkit/core`). */
const overBackend = (body: string) =>
  new Error(`REST run request failed: ${body || "Internal Server Error"}`);

/** The same answer as the app's API client throws it (lib/client.ts `refusal`). */
function overApi(status: number, body: string): ClientError {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(body);
  } catch {
    parsed = null;
  }
  const object =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  const said =
    typeof object?.error === "string"
      ? object.error
      : typeof object?.detail === "string"
        ? object.detail
        : undefined;
  return new ClientError(
    said ?? "That request failed.",
    status,
    typeof object?.code === "string" ? object.code : undefined,
    object,
  );
}

const problem = (status: number, detail: string, type = "internal") =>
  JSON.stringify({
    type: `https://open.bot/errors/${type}`,
    title: "Problem",
    status,
    detail,
  });

/** One kind of failure, as the server or the network gives it, and what the shared rule knows of it. */
type Kind = {
  readonly name: string;
  readonly answers: ReadonlyArray<{
    readonly status: number;
    readonly body: string;
    readonly type: string;
  }>;
  readonly rule: UnsentFailure;
};

const KINDS: readonly Kind[] = [
  {
    name: "OpenBot failed itself (a server error, or a gateway's with OpenBot's words)",
    answers: [
      {
        status: 500,
        body: JSON.stringify({
          type: "https://open.bot/errors/internal-server-error",
          title: "Unexpected server error.",
          status: 500,
          detail: "Unexpected server error.",
          code: "INTERNAL_SERVER_ERROR",
        }),
        type: "application/problem+json",
      },
      {
        status: 500,
        body: problem(500, "Couldn't start the run."),
        type: "application/problem+json",
      },
      {
        status: 502,
        body: problem(502, "Couldn't start the run."),
        type: "application/problem+json",
      },
      {
        status: 504,
        body: problem(504, "Couldn't start the run."),
        type: "application/problem+json",
      },
    ],
    rule: { reached: true, status: 500 },
  },
  {
    name: "only a gateway in front of OpenBot answered (a page, or a bare status)",
    answers: [
      {
        status: 502,
        body: "<html><title>502 Bad Gateway</title></html>",
        type: "text/html",
      },
      { status: 504, body: "Gateway Timeout", type: "text/plain" },
      { status: 503, body: "", type: "text/plain" },
    ],
    rule: { reached: false },
  },
  {
    name: "OpenBot refused it for now, with its sentence",
    answers: [
      {
        status: 503,
        body: problem(
          503,
          "Messages can't be sent right now. Try again in a moment.",
          "service-unavailable",
        ),
        type: "application/problem+json",
      },
    ],
    rule: {
      reached: true,
      status: 503,
      said: "Messages can't be sent right now. Try again in a moment.",
    },
  },
  {
    name: "OpenBot refused the request, with its sentence",
    answers: [
      {
        status: 409,
        body: problem(
          409,
          "This question was already answered somewhere else.",
          "conflict",
        ),
        type: "application/problem+json",
      },
    ],
    rule: {
      reached: true,
      status: 409,
      said: "This question was already answered somewhere else.",
    },
  },
];

/** The window OpenBot Desktop loads the page in: Tauri's injected IPC (lib/desktop/shell.ts). */
async function inPlace<T>(
  place: SendSurface,
  read: () => Promise<T>,
): Promise<T> {
  if (place !== "desktop") return read();
  const scope = globalThis as Record<string, unknown>;
  scope.window = {
    __TAURI_INTERNALS__: {
      invoke: async () => null,
      transformCallback: () => 0,
    },
  };
  try {
    return await read();
  } finally {
    delete scope.window;
  }
}

/** What each screen that sends a person's message draws for one failure, by the screen. */
async function messageWords(
  status: number,
  body: string,
  type: string,
): Promise<Record<string, string>> {
  const http = await overHttp(status, body, type);
  const api = overApi(status, body);
  return {
    "a Bot's main chat, run over AG-UI": stoppedReason(http),
    "a Bot's main chat, run over the backend's client": stoppedReason(
      overBackend(body),
    ),
    "a Bot's main chat, the notice under the message": (
      await failedRunReason(http, "general-assistant", async () => false)
    ).message,
    "a group, a subthread, a shared conversation, a dock reply":
      unsentSaid(api).ending.message,
    "Home, New conversation, New subthread": unsentNotice(
      api,
      failureOf(api, "Couldn't send your message. Try again."),
    ).reason.message,
  };
}

/** What each box that answers a Bot's request or question draws for one failure, by the box. */
function answerWords(status: number, body: string): Record<string, string> {
  const api = overApi(status, body);
  return {
    "the dock, the Inbox, a group, a task": answerLine(api).message,
    "a question's card in the chat": answerFailure(api).message,
    "an approval's notice in the chat": answerLine(failureOf(api, "x")).message,
  };
}

/**
 * A request's answer refused because it was answered or changed elsewhere (409): the dock draws its
 * own notice with the words to copy (request-dock.tsx `orphanSaid`), in OpenBot's sentence when it
 * wrote one, as every other answer box says the refusal.
 */
test("an answer refused as answered elsewhere: the dock says OpenBot's sentence, as every answer box does", () => {
  const api = overApi(
    409,
    problem(
      409,
      "This question was already answered somewhere else.",
      "conflict",
    ),
  );
  const said: Record<string, string | undefined> = {
    "the dock, over the answer to copy": serverSentence(api),
    ...answerWords(
      409,
      problem(
        409,
        "This question was already answered somewhere else.",
        "conflict",
      ),
    ),
  };
  expect(said).toEqual({
    "the dock, over the answer to copy":
      "This question was already answered somewhere else.",
    "the dock, the Inbox, a group, a task":
      "This question was already answered somewhere else.",
    "a question's card in the chat":
      "This question was already answered somewhere else.",
    "an approval's notice in the chat":
      "This question was already answered somewhere else.",
  });
});

const sameFor = (
  said: Record<string, string>,
  sentence: string,
): Record<string, string> =>
  Object.fromEntries(Object.keys(said).map((screen) => [screen, sentence]));

for (const place of ["browser", "desktop"] as const) {
  describe(`in ${place === "desktop" ? "OpenBot Desktop's window" : "a browser tab"}`, () => {
    for (const kind of KINDS) {
      test(`a message: ${kind.name}, one sentence on every screen`, async () => {
        const sentence = unsentSentence(kind.rule, place, "message");
        for (const { status, body, type } of kind.answers) {
          const said = await inPlace(place, () =>
            messageWords(status, body, type),
          );
          expect({ status, said }).toEqual({
            status,
            said: sameFor(said, sentence),
          });
        }
      });

      test(`an answer: ${kind.name}, one sentence in every box`, async () => {
        const sentence = unsentSentence(kind.rule, place, "answer");
        for (const { status, body } of kind.answers) {
          const said = await inPlace(place, async () =>
            answerWords(status, body),
          );
          expect({ status, said }).toEqual({
            status,
            said: sameFor(said, sentence),
          });
        }
      });
    }

    test("nothing answered at all: one sentence for a message on every screen, and one for an answer", async () => {
      const message = unsentSentence({ reached: false }, place, "message");
      const answerSentence = unsentSentence(
        { reached: false },
        place,
        "answer",
      );
      const lost = () => new NoAnswerError(new TypeError("Failed to fetch"));
      const said = await inPlace(place, async () => ({
        message: {
          "a Bot's main chat, run over AG-UI": stoppedReason(
            new TypeError("Failed to fetch"),
          ),
          "a Bot's main chat, run over the backend's client": stoppedReason(
            new Error("REST run request failed: Failed to fetch"),
          ),
          "a group, a subthread, a shared conversation, a dock reply":
            unsentSaid(lost()).ending.message,
          "Home, New conversation, New subthread": unsentNotice(
            lost(),
            failureOf(lost(), "Couldn't send your message. Try again."),
          ).reason.message,
        } as Record<string, string>,
        answer: {
          "the dock, the Inbox, a group, a task": answerLine(lost()).message,
          "a question's card in the chat": answerFailure(lost()).message,
          "an approval's notice in the chat": answerLine(failureOf(lost(), "x"))
            .message,
        } as Record<string, string>,
      }));
      expect(said).toEqual({
        message: sameFor(said.message, message),
        answer: sameFor(said.answer, answerSentence),
      });
    });
  });
}

test("each kind has its own sentence, and a message's never reads as an answer's", () => {
  const sentences = (["browser", "desktop", "phone"] as const).flatMap(
    (place) =>
      (["message", "answer"] as const).flatMap((what) =>
        [{ reached: true, status: 500 }, { reached: false }].map((rule) =>
          unsentSentence(rule, place, what),
        ),
      ),
  );
  // A browser tab and OpenBot Mobile share their words; Desktop's differ only where nothing answered.
  expect(new Set(sentences).size).toBe(6);
});
