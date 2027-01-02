import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { HttpAgent } from "@ag-ui/client";
import {
  ANSWER_NOT_SENT,
  ANSWER_UNREACHED,
  NOT_SENT,
  unsentSentence,
} from "@openbot/shared/unsent-words";
import { answerLine, unsentNotice, unsentSaid } from "@/lib/channels/unsent";
import { ClientError, NoAnswerError } from "@/lib/client";
import {
  BOT_CANNOT_RUN_MESSAGE_NOT_SENT,
  BOT_NOT_SHARED_MESSAGE_NOT_SENT,
  failedRunReason,
  laterRunFailure,
  RUN_NOT_STARTED,
  RUN_UNREACHED,
  refusedForPerson,
  STOPPED_UNNAMED,
  sendsAgain,
  stoppedReason,
  TURN_CUT_OFF,
  TURN_REFUSED,
} from "@/lib/copilot/stopped-turn";
import { failureOf } from "@/lib/load-failure";

setDefaultTimeout(30_000);

/**
 * A SEND THAT FAILS READS THE SAME WHICHEVER WAY ITS RUN TRAVELS, AND NEVER AS A RAW STATUS.
 *
 * FOUND ON OPENBOT RUN ON ONE COMPUTER: the runtime refused a run 503, and the conversation said
 * "HTTP 503: …" under the message, with no Try again. On OpenBot Cloud the same refusal says the
 * message wasn't sent, with Try again. A run goes to the runtime through one of two clients: on Cloud,
 * CopilotKit's Intelligence agent (`REST run request failed: <the body>`); on one computer, where the
 * runtime answers `mode: "sse"`, AG-UI's HTTP agent (`HTTP <status>: <the body>`, the status kept).
 * Only the first was read.
 *
 * Each refusal here is made by the real AG-UI HTTP agent against a server that answers as the runtime
 * or a proxy in front of it does, and read beside the same answer in the Intelligence client's words:
 * the two must say the same thing. The browser's own words for a request that got nothing back are
 * the ones Chromium, WebKit and Firefox throw.
 */

/** What the server answers next: a status, a body, and its type. */
let answer = { status: 503, body: "", type: "application/json" };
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

/** The error the real AG-UI HTTP agent fails a run with, the server answering `status` and `body`. */
async function refusedOverHttp(
  status: number,
  body: string,
  type = "application/json",
): Promise<unknown> {
  answer = { status, body, type };
  const agent = new HttpAgent({ url: `http://127.0.0.1:${server.port}/run` });
  try {
    await agent.runAgent();
  } catch (error) {
    return error;
  }
  throw new Error(`a ${status} did not fail the run`);
}

/** The same answer as CopilotKit's Intelligence agent reports it (`@copilotkit/core`). */
const overIntelligence = (body: string) =>
  new Error(`REST run request failed: ${body}`);

/** A status, as a person must never read one. */
const RAW_STATUS = /HTTP \d{3}/;

/** The server's own sentence for a run it refused for now, as a person reads it. */
const SAID_503 = "Messages can't be sent right now. Try again in a moment.";
const PROBLEM_503 = JSON.stringify({
  type: "https://open.bot/errors/service-unavailable",
  title: "Service unavailable.",
  status: 503,
  detail: SAID_503,
});
/**
 * A plain problem (`about:blank`, RFC 9457): the backend passing on its own words, written for whoever
 * debugs it, never OpenBot's sentence for the person.
 */
const PLAIN_PROBLEM_503 = JSON.stringify({
  type: "about:blank",
  title: "Service Unavailable",
  status: 503,
  detail: "Failed to resolve Learning Container",
});
/** OpenBot's unexpected server error: nothing the person can act on. */
const INTERNAL_500 = JSON.stringify({
  type: "https://open.bot/errors/internal-server-error",
  title: "Unexpected server error.",
  status: 500,
  detail: "Unexpected server error.",
  code: "INTERNAL_SERVER_ERROR",
});
/**
 * A server error of OpenBot's own type with its own words, under any code but the unexpected one:
 * still nothing the person can act on. FOUND ON THE FUSE: a 500 problem "Couldn't start the run."
 * was said in place of the not-sent sentence (desktop-problems.test.ts).
 */
const openBotServerError = (status: number) =>
  JSON.stringify({
    type: "https://open.bot/errors/internal",
    title: "Internal error",
    status,
    detail: "Couldn't start the run.",
    requestId: "req_run500",
  });
const PROBLEM_403 = JSON.stringify({
  type: "https://open.bot/errors/model-not-allowed",
  title: "Forbidden.",
  status: 403,
  detail: "Your admin hasn't allowed this model. Ask them to allow it.",
});

describe("a first run the runtime refused", () => {
  /*
   * SEEN IN REAL USE: a Bot's main chat whose run the server refused 503 with its own
   * sentence said "OpenBot's backend couldn't start this turn..." in its place, while a group and Home
   * said the sentence. Now every send says it (`unsentSaid`, lib/channels/unsent.ts).
   */
  test("the server refused it with a sentence for the person: that sentence, with Try again, whichever way it travelled", async () => {
    const refused = await refusedOverHttp(
      503,
      PROBLEM_503,
      "application/problem+json",
    );
    expect(stoppedReason(refused)).toBe(SAID_503);
    expect(stoppedReason(overIntelligence(PROBLEM_503))).toBe(SAID_503);
    const reason = await failedRunReason(
      refused,
      "general-assistant",
      async () => false,
    );
    expect(reason.message).toBe(SAID_503);
    expect(sendsAgain(reason)).toBe(true);
  });

  test("the backend answered with nothing for the person: said as a message not sent, with Try again, as on Cloud", async () => {
    for (const [status, body] of [
      [500, '{"error":"Failed to resolve Learning Container"}'],
      [502, '{"error":{"code":"RUNNER_UNAVAILABLE"}}'],
      [503, PLAIN_PROBLEM_503],
      [500, INTERNAL_500],
      [500, openBotServerError(500)],
      [502, openBotServerError(502)],
      [504, openBotServerError(504)],
    ] as const) {
      const refused = await refusedOverHttp(status, body);
      const said = stoppedReason(refused);
      expect([status, said]).toEqual([status, RUN_NOT_STARTED]);
      expect(said).toBe(stoppedReason(overIntelligence(body)));
      expect(said).not.toMatch(RAW_STATUS);
    }
  });

  test("nothing answered but a proxy's page or status: said as the backend out of reach, with Try again", async () => {
    for (const [status, body, type] of [
      [502, "<html><title>502 Bad Gateway</title></html>", "text/html"],
      [504, "Gateway Timeout", "text/plain"],
      [503, "", "text/plain"],
    ] as const) {
      const refused = await refusedOverHttp(status, body, type);
      const said = stoppedReason(refused);
      expect([status, said]).toEqual([status, RUN_UNREACHED]);
      expect(said).not.toMatch(RAW_STATUS);
    }
  });

  test("refused for the person: their own sentence, drawn as a refusal, as on Cloud", async () => {
    const refused = await refusedOverHttp(403, PROBLEM_403);
    expect(stoppedReason(refused)).toBe(
      "Your admin hasn't allowed this model. Ask them to allow it.",
    );
    expect(refusedForPerson(refused)).toBe(true);
    expect(refusedForPerson(overIntelligence(PROBLEM_403))).toBe(true);
  });

  test("a Bot the runtime can't build: the same sentence as on Cloud, once the server says it is still theirs", async () => {
    const refused = await refusedOverHttp(404, '{"error":"Agent not found"}');
    const stillTheirs = async () => false;
    const reason = await failedRunReason(
      refused,
      "general-assistant",
      stillTheirs,
    );
    expect(reason.message).toBe(BOT_CANNOT_RUN_MESSAGE_NOT_SENT);
    // Sent again, it meets the same refusal until its setup is finished: no Try again.
    expect(sendsAgain(reason)).toBe(false);
    expect(
      (
        await failedRunReason(
          overIntelligence('{"error":"Agent not found"}'),
          "general-assistant",
          stillTheirs,
        )
      ).message,
    ).toBe(BOT_CANNOT_RUN_MESSAGE_NOT_SENT);
  });

  test("the browser got nothing back: said as the backend out of reach, never the browser's words", () => {
    for (const words of [
      "Failed to fetch",
      "Load failed",
      "NetworkError when attempting to fetch resource.",
    ]) {
      const said = stoppedReason(new TypeError(words));
      expect([words, said]).toEqual([words, RUN_UNREACHED]);
    }
  });
});

/*
 * A group, Home, a subthread, a reply in the dock and the phone say a send that failed through the
 * same rule (`unsentSaid`, shared/unsent-words.ts). FOUND ON THE FUSE: the main chat said a 500
 * problem's "Couldn't start the run." for a message never sent, and the shared rule would have said
 * it too on every other send.
 */
describe("every other send, through the one rule", () => {
  const refused = (status: number, detail: string) =>
    new ClientError(detail, status, undefined, {
      type: "https://open.bot/errors/internal",
      status,
      detail,
    });

  test("OpenBot failing itself (a server error or a gateway's) says the message wasn't sent, never its own words", () => {
    for (const status of [500, 502, 504]) {
      expect([
        status,
        unsentSaid(refused(status, "Couldn't start the run.")).ending.message,
      ]).toEqual([status, NOT_SENT]);
    }
  });

  test("a refusal for now, or of the request, says the server's sentence", () => {
    for (const status of [503, 403, 409]) {
      expect([
        status,
        unsentSaid(refused(status, "Sending is paused for a moment.")).ending
          .message,
      ]).toEqual([status, "Sending is paused for a moment."]);
    }
  });
});

/*
 * A SCREEN'S NOTICE AND AN ANSWER'S LINE SAY A FAILURE BY THE RULE, NEVER THE ERROR'S OWN TEXT.
 * FOUND ON STAGING: a send from Home the server refused 500 said its problem's
 * "Couldn't start the run." with Try again, while a Bot's chat and a group said "Your message wasn't
 * sent. Try again.". Home's notice (`useUnsentNotice`, New conversation's and New subthread's too)
 * took the screen's words, built from the error itself (`failureOf`), for every failure but an
 * unreached one and a refusal for good. Each answer box drew `failureSaid(answer.error)` the same way.
 */
describe("a screen's notice and an answer's line, through the one rule", () => {
  const problem = (status: number, detail: string, extra = {}) =>
    new ClientError(detail, status, undefined, {
      type: "https://open.bot/errors/internal",
      status,
      detail,
      ...extra,
    });
  /** What Home passes for a send of the box that failed (routes/_authed/_app/index.tsx). */
  const homeSaid = (caught: unknown) =>
    unsentNotice(
      caught,
      failureOf(caught, "Couldn't send your message. Try again."),
    );

  test("OpenBot failing itself says not sent, with Try again, on Home as in a chat", () => {
    for (const status of [500, 502, 504]) {
      const said = homeSaid(problem(status, "Couldn't start the run."));
      expect([status, said.reason.message, said.sendsAgain]).toEqual([
        status,
        NOT_SENT,
        true,
      ]);
    }
  });

  test("a refusal for now or of the request says the server's sentence; nothing answering says the connection", () => {
    expect(homeSaid(problem(503, "Sending is paused.")).reason.message).toBe(
      "Sending is paused.",
    );
    expect(homeSaid(problem(409, "That Bot is busy.")).reason.message).toBe(
      "That Bot is busy.",
    );
    expect(
      homeSaid(new NoAnswerError(new TypeError("Failed to fetch"))).reason
        .message,
    ).toBe(
      "Couldn't reach OpenBot, so your message wasn't sent. Check your connection and try again.",
    );
  });

  test("a failure that never was OpenBot's answer keeps the screen's words", () => {
    const own = new Error("'notes.txt' couldn't be read. Attach it again.");
    expect(homeSaid(own).reason.message).toBe(own.message);
  });

  test("an answer to a Bot's request or question: not its error's text for a server failure", () => {
    for (const status of [500, 502, 504, 401])
      expect([
        status,
        answerLine(problem(status, "Couldn't start the run.")).message,
      ]).toEqual([status, ANSWER_NOT_SENT]);
    expect(answerLine(problem(409, "This was answered already.")).message).toBe(
      "This was answered already.",
    );
    expect(
      answerLine(new NoAnswerError(new TypeError("Failed to fetch"))).message,
    ).toBe(ANSWER_UNREACHED);
    const own = new Error("That file is too large.");
    expect(answerLine(own)).toBe(own);
  });
});

/*
 * A SEND NOTHING ANSWERED SAYS WHAT THE PERSON CAN DO WHERE THEY ARE. FOUND ON STAGING:
 * a browser tab said "Try again, or quit and reopen OpenBot.", where there is nothing to
 * quit. ChatGPT ("A network error occurred.") and Claude name the connection for a send that went
 * nowhere, with a retry, and never ask a web user to restart anything. OpenBot Desktop, whose own
 * OpenBot may be what stopped, keeps quit and reopen.
 */
describe("a send nothing answered, where the person is", () => {
  const IN_A_BROWSER =
    "Couldn't reach OpenBot, so your message wasn't sent. Check your connection and try again.";
  const IN_DESKTOP =
    "Couldn't reach OpenBot, so your message wasn't sent. Try again, or quit and reopen OpenBot.";
  const OPENING_IN_A_BROWSER =
    "Couldn't reach OpenBot. Check your connection and try again.";
  const OPENING_IN_DESKTOP =
    "Couldn't reach OpenBot. Try again, or quit and reopen OpenBot.";

  /** Every way this page says a send nothing answered: a group's or Home's, a run's, a run's opening. */
  const saidHere = () => [
    unsentSaid(new NoAnswerError(new TypeError("Failed to fetch"))).ending
      .message,
    stoppedReason(new TypeError("Failed to fetch")),
    stoppedReason(new Error("REST run request failed: Failed to fetch")),
    stoppedReason(new Error("REST connect request failed: Failed to fetch")),
  ];

  test("the shared rule: a browser tab and OpenBot Mobile say check your connection, OpenBot Desktop says quit and reopen", () => {
    expect(unsentSentence({ reached: false }, "browser", "message")).toBe(
      IN_A_BROWSER,
    );
    expect(unsentSentence({ reached: false }, "phone", "message")).toBe(
      IN_A_BROWSER,
    );
    expect(unsentSentence({ reached: false }, "desktop", "message")).toBe(
      IN_DESKTOP,
    );
  });

  test("in a browser tab, every send and opening says to check the connection, never to quit", () => {
    expect(saidHere()).toEqual([
      IN_A_BROWSER,
      IN_A_BROWSER,
      IN_A_BROWSER,
      OPENING_IN_A_BROWSER,
    ]);
  });

  test("in OpenBot Desktop's window, the same failures say quit and reopen OpenBot", () => {
    // The window OpenBot Desktop loads the page in: Tauri's injected IPC is how the page knows it
    // is there (lib/desktop/shell.ts). No DOM here, so the window is only that.
    const scope = globalThis as Record<string, unknown>;
    scope.window = {
      __TAURI_INTERNALS__: {
        invoke: async () => null,
        transformCallback: () => 0,
      },
    };
    try {
      expect(saidHere()).toEqual([
        IN_DESKTOP,
        IN_DESKTOP,
        IN_DESKTOP,
        OPENING_IN_DESKTOP,
      ]);
    } finally {
      delete scope.window;
    }
  });
});

describe("a send whose turn never began offers Try again by its code, never its words", () => {
  test("one that may pass if sent again: the backend out of reach or refusing, a Bot that couldn't be reached", async () => {
    for (const failure of [
      { message: RUN_UNREACHED },
      { message: RUN_NOT_STARTED },
      // The server's RUN_ERROR for a connected Bot nothing answered at: words, no code.
      {
        message:
          "Couldn't reach Stock agent. Check that it's running and that its address on its Setup page is right, then try again.",
      },
      await failedRunReason(
        await refusedOverHttp(503, PROBLEM_503),
        "general-assistant",
        async () => false,
      ),
    ])
      expect([failure.message, sendsAgain(failure)]).toEqual([
        failure.message,
        true,
      ]);
  });

  test("one that can't go until somebody changes something: the Bot not shared any more", async () => {
    const gone = await failedRunReason(
      await refusedOverHttp(404, '{"error":"Agent not found"}'),
      "general-assistant",
      async () => true,
    );
    expect(gone.message).toBe(BOT_NOT_SHARED_MESSAGE_NOT_SENT);
    expect(sendsAgain(gone)).toBe(false);
    // The same failure said in other words is still the same refusal: decided by the failure.
    const reworded = { ...gone, message: "Other words." };
    expect(sendsAgain(reworded)).toBe(false);
  });
});

describe("a run that had begun", () => {
  test("cut in this browser: said as a turn cut off, never the browser's words", () => {
    for (const words of [
      "network error",
      "Load failed",
      "The network connection was lost.",
      "Error in input stream",
    ])
      expect([words, laterRunFailure(new TypeError(words))]).toEqual([
        words,
        TURN_CUT_OFF,
      ]);
  });

  test("a later run refused over HTTP: said as Cloud says it, the work kept", async () => {
    expect(laterRunFailure(await refusedOverHttp(503, PROBLEM_503))).toBe(
      TURN_REFUSED,
    );
    expect(
      laterRunFailure(await refusedOverHttp(502, "Bad Gateway", "text/plain")),
    ).toBe(TURN_CUT_OFF);
  });

  test("a RUN_ERROR that passed a status on is said in a sentence, the status to the console", () => {
    for (const words of [
      "HTTP 500: Internal Server Error",
      'HTTP 503: {"detail":"upstream unavailable"}',
    ]) {
      const said = stoppedReason(words);
      expect([words, said]).toEqual([words, STOPPED_UNNAMED]);
    }
  });
});
