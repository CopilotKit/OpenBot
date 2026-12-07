import { describe, expect, test } from "bun:test";
import { AgentThreadLockedError } from "@copilotkit/react-core/v2";
import {
  asksToCarryOn,
  BOT_CANNOT_RUN,
  BOT_CANNOT_RUN_MESSAGE_NOT_SENT,
  CONNECT_NOT_OPENED,
  CONNECTION_CUT_OFF,
  failedRunReason,
  laterRunFailure,
  RUN_NOT_STARTED,
  STOPPED_UNNAMED,
  stoppedReason,
  THREAD_BUSY,
  TURN_CUT_OFF,
  TURN_INTERRUPTED,
  TURN_REFUSED,
  threadBusy,
} from "../src/lib/copilot/stopped-turn";

/**
 * What a person is told when a turn ends and no answer came.
 *
 * The cases are the three things that actually arrive: the sentence the deployment's stall watchdog
 * wrote into the run, an error thrown in the browser, and nothing at all.
 */

/*
 * FOUND ON A PERSON'S 1.1.2 DESKTOP. The server stopped and started again in the middle of a long
 * turn of file saves. The run that would have carried the last save's result was never made, and the
 * failure was dropped as if the person had pressed Stop: the turn ended with nothing said.
 */
describe("a later run of a turn that fails", () => {
  test("says the turn was cut off when the backend couldn't be reached, and keeps what it did", () => {
    expect(
      laterRunFailure(new Error("REST run request failed: Failed to fetch")),
    ).toBe(TURN_CUT_OFF);
    expect(laterRunFailure(new TypeError("Failed to fetch"))).toBe(
      TURN_CUT_OFF,
    );
    // Not the first run's sentence: the message was sent and the Bot worked on it.
    expect(TURN_CUT_OFF).not.toContain("wasn't sent");
  });

  /*
   * FOUND ON OPENBOT CLOUD, 2026-12-01. The server carrying a long turn ran out of memory and was
   * restarted, the backend ended the run "Runner connection dropped", and the person read that
   * OpenBot's backend had stopped answering. It had not, and they could not tell why the Bot stopped.
   */
  test("a run its server dropped says the Bot was interrupted, not that the backend stopped answering", () => {
    // The exact words the backend's event store ends such a run with.
    const said = stoppedReason("Runner connection dropped");
    expect(said).toBe(TURN_INTERRUPTED);
    expect(said).not.toContain("stopped answering");
    expect(said).toContain("interrupted");
    expect(said).toContain("What it saved is shown here.");
  });

  /*
   * FOUND ON A CLOUD 1.2.0-rc.1 DOGFOOD. A Bot's connection to its model was cut part way, and the
   * run ended with the fetch's own words, shown in red word for word. Then it was said to be OpenBot's
   * backend that stopped answering, which was answering all along.
   */
  test("a run whose Bot's connection was cut says so, never the socket's words or the backend", () => {
    for (const said of [
      // Bun's fetch, exactly as the conversation showed it.
      "ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()",
      // Node's and undici's for the same.
      "socket hang up",
      "read ECONNRESET",
      "terminated",
      "other side closed",
    ]) {
      expect([said, stoppedReason(said)]).toEqual([said, CONNECTION_CUT_OFF]);
      // Thrown in this browser, the cut connection is its own, to the backend.
      expect([said, laterRunFailure(new TypeError(said))]).toEqual([
        said,
        TURN_CUT_OFF,
      ]);
    }
    expect(CONNECTION_CUT_OFF).not.toContain("backend");
    /*
     * FOUND ON OPENBOT CLOUD, 2026-12-03: a Bot's connection to its model was cut while it wrote a
     * Google Slides deck. A Bot in Python cut the same way passes on Python's words, exactly as
     * httpx, h11 and the OpenAI SDK raise them (the OpenAI SDK's "Connection error." around httpx's
     * ReadError, read from a stream reset part way). Only ever the Bot's: never this browser's.
     */
    for (const said of [
      "[Errno 54] Connection reset by peer",
      "[Errno 104] Connection reset by peer",
      "peer closed connection without sending complete message body (incomplete chunked read)",
      "peer closed connection without sending complete message body (received 120 bytes, expected 4096)",
      "Server disconnected without sending a response.",
      "Connection error.",
    ]) {
      expect([said, stoppedReason(said)]).toEqual([said, CONNECTION_CUT_OFF]);
      expect([said, laterRunFailure(new Error(said))]).toEqual([
        said,
        CONNECTION_CUT_OFF,
      ]);
    }
    // A sentence that only mentions a connection is still passed on in its own words.
    expect(
      stoppedReason(
        "The connection to Claude dropped. Ask the Bot to carry on.",
      ),
    ).toBe("The connection to Claude dropped. Ask the Bot to carry on.");
  });

  test("passes on any other failure in its own words", () => {
    expect(laterRunFailure(new Error("The model refused the request."))).toBe(
      "The model refused the request.",
    );
  });

  test("says nothing about a run stopped here", () => {
    expect(
      laterRunFailure(
        new DOMException("The user aborted a request.", "AbortError"),
      ),
    ).toBeNull();
    expect(
      laterRunFailure(new Error("signal is aborted without reason")),
    ).toBeNull();
  });
});

/*
 * FOUND ON OPENBOT CLOUD, 2026-12-05: a turn sent while the stopped run before it still held the
 * conversation ended "Thread 0b7e2c1a-4f3d-4e8a-9c21-6d5f8a3b2e10 is locked", word for word, under
 * the person's message.
 */
describe("a run refused because the conversation still had a run going", () => {
  test("is known in both shapes the client reports it, and in no other", () => {
    // Through the backend's event store: CopilotKit's client, on the runtime's 409.
    expect(
      threadBusy(
        new AgentThreadLockedError("0b7e2c1a-4f3d-4e8a-9c21-6d5f8a3b2e10"),
      ),
    ).toBe(true);
    expect(threadBusy(new AgentThreadLockedError())).toBe(true);
    // Over the runtime's own event stream: its RUN_ERROR, and that RUN_ERROR's words.
    expect(
      threadBusy({
        type: "RUN_ERROR",
        message: "Thread already running",
        code: "THREAD_ALREADY_RUNNING",
      }),
    ).toBe(true);
    expect(threadBusy("Thread already running")).toBe(true);
    for (const other of [
      new Error("The endpoint refused the connection"),
      "Thread access denied",
      "REST run request failed: Failed to fetch",
      undefined,
    ])
      expect([other, threadBusy(other)]).toEqual([other, false]);
  });

  test("is said in plain words with a way on, never with the conversation's id", () => {
    const said = stoppedReason(
      new AgentThreadLockedError("0b7e2c1a-4f3d-4e8a-9c21-6d5f8a3b2e10"),
    );
    expect(said).toBe(THREAD_BUSY);
    expect(said).not.toContain("0b7e2c1a");
    expect(asksToCarryOn(said)).toBe(true);
    expect(stoppedReason("Thread already running")).toBe(THREAD_BUSY);
    // A later run of a turn refused the same way.
    expect(
      laterRunFailure(
        new AgentThreadLockedError("0b7e2c1a-4f3d-4e8a-9c21-6d5f8a3b2e10"),
      ),
    ).toBe(THREAD_BUSY);
  });
});

describe("words from upstream that name something by its id", () => {
  test("are never said to a person", () => {
    for (const raw of [
      "Run 0f9c2e7a-41b3-4c1d-9a8e-2b6f1d3c4e5a not found",
      "Thread 0b7e2c1a-4f3d-4e8a-9c21-6d5f8a3b2e10 has no runner",
    ])
      expect([raw, stoppedReason(new Error(raw))]).toEqual([
        raw,
        STOPPED_UNNAMED,
      ]);
  });
});

describe("the reason a turn ended", () => {
  test("passes on what ended the turn, in its own words", () => {
    expect(
      stoppedReason(
        "Risk Analyst stopped responding. Nothing arrived from it for 2 minutes, so this turn was ended. Ask again, or check that the Bot is running.",
      ),
    ).toContain("Risk Analyst stopped responding");
  });

  test("reads an Error the same way, because a failed run carries one", () => {
    expect(
      stoppedReason(new Error("The endpoint refused the connection")),
    ).toBe("The endpoint refused the connection");
  });

  test("says OpenBot couldn't reach its backend only when nothing answered, never the raw request failure", () => {
    // What CopilotKit's Intelligence agent throws when the fetch itself fails: Chromium's words,
    // WebKit's, Firefox's, and a proxy's page or status text in front of a backend that is down.
    for (const failed of [
      "Failed to fetch",
      "Load failed",
      "NetworkError when attempting to fetch resource.",
      "Bad Gateway",
      "<html><head><title>502 Bad Gateway</title></head></html>",
    ]) {
      expect([
        failed,
        stoppedReason(`REST run request failed: ${failed}`),
      ]).toEqual([
        failed,
        "OpenBot couldn't reach its backend, so your message wasn't sent. Try again, or quit and reopen OpenBot.",
      ]);
      // The same failure on joining a thread, which sends nothing.
      expect([
        failed,
        stoppedReason(`REST connect request failed: ${failed}`),
      ]).toEqual([
        failed,
        "OpenBot couldn't reach its backend. Try again, or quit and reopen OpenBot.",
      ]);
    }
  });

  /*
   * FOUND ON OPENBOT CLOUD, 2026-12-03 (Desktop 1.2.0-rc.5 connected to Cloud 1.2.9). The backend
   * answered each run with its own body, and the person was told it couldn't be reached and to quit
   * and reopen OpenBot. A backend that answered is never said to be out of reach.
   */
  test("a run the backend answered and refused never says the backend couldn't be reached", () => {
    for (const body of [
      // The runtime's own refusal, a fault behind it, and a 403 and a 409 that are no OpenBot problem.
      '{"error":"Failed to resolve Learning Container"}',
      '{"error":"Forbidden"}',
      '{"error":{"code":"THREAD_LOCK_FAILED","message":"Thread is already locked by another runner.","category":"conflict","retryable":true}}',
      '{"type":"about:blank","title":"Forbidden","status":403,"detail":"Failed to resolve Learning Container"}',
      '{"type":"https://open.bot/errors/internal-server-error","title":"Unexpected server error.","status":500,"detail":"Unexpected server error.","code":"INTERNAL_SERVER_ERROR"}',
    ]) {
      const run = stoppedReason(new Error(`REST run request failed: ${body}`));
      expect([body, run]).toEqual([body, RUN_NOT_STARTED]);
      const connect = stoppedReason(`REST connect request failed: ${body}`);
      expect([body, connect]).toEqual([body, CONNECT_NOT_OPENED]);
      for (const shown of [run, connect]) {
        expect(shown).not.toContain("couldn't reach");
        expect(shown).not.toContain("{");
        expect(shown).not.toContain("Learning Container");
      }
      // Part way through a turn, the Bot's work stands, and the backend is not said to have stopped.
      expect([
        body,
        laterRunFailure(new Error(`REST run request failed: ${body}`)),
      ]).toEqual([body, TURN_REFUSED]);
    }
    expect(RUN_NOT_STARTED).toContain("wasn't sent");
    expect(CONNECT_NOT_OPENED).not.toContain("wasn't sent");
    expect(TURN_REFUSED).not.toContain("wasn't sent");
  });

  test("a 403 and a 409 the server refused for the person say the server's own sentence", () => {
    // The run gate's refusals (server/src/admin/gate.ts `refusal`): an OpenBot problem with its
    // detail, and `error` beside it, as CopilotKit's Intelligence agent throws them.
    const forbidden =
      "This Bot uses openai/gpt-6.1-terra, which isn't an allowed model. Ask an admin to allow it.";
    expect(
      stoppedReason(
        `REST run request failed: {"type":"https://open.bot/errors/model-not-allowed","title":"That model isn't allowed.","status":403,"detail":"${forbidden}","code":"MODEL_NOT_ALLOWED","category":"permission","retryable":false,"requestId":"req_1","traceId":"t1","error":"${forbidden}"}`,
      ),
    ).toBe(forbidden);
    const conflict =
      "The AI connection for this conversation changed while the Bot was starting. Send your message again.";
    expect(
      stoppedReason(
        `REST run request failed: {"type":"https://open.bot/errors/conflict","title":"Conflict.","status":409,"detail":"${conflict}","code":"CONFLICT","category":"conflict","retryable":true,"requestId":"req_2","traceId":"t2","error":"${conflict}"}`,
      ),
    ).toBe(conflict);
  });

  test("a refused request says the Bot isn't shared any more only when the server says the Bot is gone", async () => {
    const gone = async () => true;
    const here = async () => false;
    const unknown = async (): Promise<boolean> => {
      throw new Error("Failed to fetch");
    };
    // The runtime's refusal of a Bot that is not the person's, as CopilotKit's Intelligence agent
    // reports it: the same shape as a back end that is down.
    const refused = new Error(
      `REST run request failed: {"error":"Agent not found","message":"Agent 'pipeline-bot' does not exist"}`,
    );
    expect((await failedRunReason(refused, "pipeline-bot", gone)).message).toBe(
      "This Bot isn't shared with you any more, so your message wasn't sent. Its owner or an admin can share it again.",
    );
    // Joining its thread sends nothing, so nothing is said about a message.
    expect(
      (
        await failedRunReason(
          "REST connect request failed: Not found",
          "pipeline-bot",
          gone,
        )
      ).message,
    ).toBe(
      "This Bot isn't shared with you any more. Its owner or an admin can share it again.",
    );
    // Still theirs: the backend has no Bot to run from the setup it has, and says so. Nobody could
    // say: the backend answered and refused, and nothing more is claimed.
    expect((await failedRunReason(refused, "pipeline-bot", here)).message).toBe(
      BOT_CANNOT_RUN_MESSAGE_NOT_SENT,
    );
    expect(
      (await failedRunReason(refused, "pipeline-bot", unknown)).message,
    ).toBe(RUN_NOT_STARTED);
    // A backend that didn't answer at all is still called what it is.
    expect(
      (
        await failedRunReason(
          new Error("REST run request failed: Failed to fetch"),
          "pipeline-bot",
          here,
        )
      ).message,
    ).toBe(
      "OpenBot couldn't reach its backend, so your message wasn't sent. Try again, or quit and reopen OpenBot.",
    );
    // A Bot's own words are never second-guessed, whatever the server would say of the Bot.
    expect(
      (await failedRunReason("invalid x-api-key", "pipeline-bot", gone))
        .message,
    ).toBe("invalid x-api-key");
  });

  test("a run the server refused for the person says the server's sentence, not that the backend is unreachable", async () => {
    // An admin's model allowlist refused the run. The server answers a problem (RFC 9457) whose type
    // is OpenBot's own, and CopilotKit's Intelligence agent throws exactly this: its own prefix and
    // the body as it came, the 403 gone.
    const sentence =
      "This Bot uses openai/gpt-6.1-terra, which isn't an allowed model. Ask an admin to allow it.";
    const refused = new Error(
      `REST run request failed: {"type":"https://open.bot/errors/model-not-allowed","title":"That model isn't allowed.","status":403,"detail":"${sentence}","code":"MODEL_NOT_ALLOWED","category":"permission","retryable":false,"requestId":"req_6f1c2a9e-0b7d-4e57-9a43-1d2f3c4b5a69","traceId":"4bf92f3577b34da6a3ce929d0e0e4736","error":"${sentence}"}`,
    );
    expect(stoppedReason(refused)).toBe(sentence);
    // The Bot is still theirs, and the server is not asked again: it already said why.
    let asked = false;
    expect(
      (
        await failedRunReason(refused, "general-assistant", async () => {
          asked = true;
          return false;
        })
      ).message,
    ).toBe(sentence);
    expect(asked).toBe(false);

    // "Use Bots" turned off for the person: the same gate's other refusal, read the same way.
    const capability =
      "Your admin hasn't turned on Use Bots for you. Ask an admin to turn it on.";
    expect(
      stoppedReason(
        `REST run request failed: {"type":"https://open.bot/errors/capability-required","title":"An admin hasn't turned this on for you.","status":403,"detail":"${capability}","code":"CAPABILITY_REQUIRED","category":"permission","retryable":false,"requestId":"req_1","traceId":"t1","capability":"useBots","error":"${capability}"}`,
      ),
    ).toBe(capability);

    // Anything else the backend answered is said in the person's terms (a raw body, a problem that is
    // not OpenBot's own, a server fault), and only what is no answer at all is "couldn't reach".
    for (const body of [
      '{"error":"Failed to resolve Learning Container"}',
      '{"type":"about:blank","title":"Forbidden","status":403,"detail":"Failed to resolve Learning Container"}',
      '{"type":"https://open.bot/errors/internal-server-error","title":"Unexpected server error.","status":500,"detail":"Unexpected server error.","code":"INTERNAL_SERVER_ERROR"}',
    ])
      expect(stoppedReason(`REST run request failed: ${body}`)).toBe(
        RUN_NOT_STARTED,
      );
    expect(stoppedReason("REST run request failed: not json at all")).toBe(
      "OpenBot couldn't reach its backend, so your message wasn't sent. Try again, or quit and reopen OpenBot.",
    );
  });

  /*
   * FOUND ON OPENBOT CLOUD, 2026-12-03. Travis opened a conversation with a public Bot moved in from
   * a colleague's OpenBot Desktop, and every run was answered 404 with exactly this body: the Bot had
   * no instructions, so the runtime built nothing for it. The API still listed it, and read it back.
   * He was told OpenBot couldn't reach its backend, and to quit and reopen it.
   */
  test("a run of a Bot the backend can't build says the Bot can't run, not that the backend is out of reach", async () => {
    const answered = new Error(
      `REST run request failed: {"error":"Agent not found","message":"Agent 'picked-9d4618b6-8828-4a01-abfe-7c7d24247044' does not exist"}`,
    );
    const stillHis = async () => false;
    const reason = await failedRunReason(
      answered,
      "picked-9d4618b6-8828-4a01-abfe-7c7d24247044",
      stillHis,
    );
    expect(reason.message).toBe(BOT_CANNOT_RUN_MESSAGE_NOT_SENT);
    expect(reason.message).not.toContain("couldn't reach");
    expect(reason.message).not.toContain("quit and reopen");
    expect(reason.message).not.toContain("picked-");
    // Joining its conversation sends nothing, so nothing is said about a message.
    expect(
      (
        await failedRunReason(
          `REST connect request failed: {"error":"Agent not found","message":"Agent 'x' does not exist"}`,
          "x",
          stillHis,
        )
      ).message,
    ).toBe(BOT_CANNOT_RUN);
  });

  test("says so plainly when nothing was reported, rather than inventing a cause", () => {
    // This is the one moment a person has no other way to find out what went wrong, so a guess here
    // would be worse than an admission.
    expect(stoppedReason(undefined)).toBe(
      "The Bot stopped without saying why.",
    );
    expect(stoppedReason("")).toBe("The Bot stopped without saying why.");
    expect(stoppedReason("   ")).toBe("The Bot stopped without saying why.");
    expect(stoppedReason(new Error(""))).toBe(
      "The Bot stopped without saying why.",
    );
    expect(stoppedReason({ message: "not a string or an Error" })).toBe(
      "The Bot stopped without saying why.",
    );
  });
});
