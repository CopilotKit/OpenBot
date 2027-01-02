import {
  NO_WORK,
  type RunWork,
  mayHaveStarted as runMayHaveStarted,
  workAfter,
} from "@openbot/shared/run-work";
import { type AbstractAgent, useAgent } from "@copilotkit/react-core/v2";
import { runCancelled } from "@openbot/shared/turn-stopped";
import {
  NOT_SENT,
  openBotAnswered,
  saysServerSentence,
  unsentSentence,
} from "@openbot/shared/unsent-words";
import { useEffect, useState } from "react";
import { botNoLongerUsable } from "@/lib/agents/queries";
import { refusedForGood } from "@/lib/channels/send-refused";
import { unsentSaid } from "@/lib/channels/unsent";
import { ClientError } from "@/lib/client";
import { FAILURE_WORDS, wordsHere } from "@/lib/copilot/failure-words";
import { startedRunId, TURN_STOPPED } from "@/lib/copilot/quiet-run";
import { resumesAtOf } from "@/lib/copilot/reconnecting";
import { problemRequestId, recordProblem } from "@/lib/desktop/problems";
import { pageSurface } from "@/lib/desktop/shell";
import { useClearWhenHoldEnds } from "@/lib/held-ends";
import {
  BUSY,
  type Failure,
  isHeld,
  TOO_MANY_REQUESTS,
} from "@/lib/load-failure";
import { isPlanRequired, showCardNeeded } from "@/lib/plan/card-needed";

/**
 * Why the last turn ended without an answer, for a surface that has to say so itself.
 *
 * A run can end three ways. It finishes, which needs no explanation. It fails in the browser, which
 * arrives as an error. Or the Bot's own stream stops producing anything and this deployment ends the
 * turn for it, which arrives as a RUN_ERROR carrying the sentence the server wrote (see
 * the server). The last two both leave the same hole on screen: the composer
 * unlocks, the spinner disappears, and nothing says what happened.
 *
 * The reason is kept as a sentence rather than a flag because the reasons are not interchangeable. A
 * Bot that refused, a Bot whose endpoint is down and a Bot that simply stopped talking are three
 * different things to be told, and only the thing that ended the turn knows which one it was.
 */

/**
 * The sentence to show, in the words of whatever ended the turn.
 *
 * Falls back only when there is genuinely nothing to pass on. Saying "the Bot stopped without saying
 * why" is honest about that; inventing a cause would not be, and this is the one moment a person has
 * no other way to find out what went wrong.
 */
export function stoppedReason(reported: unknown): string {
  const said =
    reported instanceof Error
      ? reported.message
      : typeof reported === "string"
        ? reported
        : "";
  notePlanRefusal(reported);
  if (threadBusy(reported)) return THREAD_BUSY;
  const busy = tooManyRuns(reported);
  if (busy) return busy.message;
  const refused = refusalForPerson(reported);
  if (refused) return refused;
  const server = runUnsent(reported);
  if (server) return server.message;
  const notStarted = backEndRefused(reported);
  if (notStarted) return notStarted;
  const unreachable = backEndUnreachable(reported);
  if (unreachable) return unreachable;
  /*
   * NOTHING CAME BACK AT ALL: this browser's own request failed before anything answered it. The
   * Intelligence client wraps that (`REST run request failed: Failed to fetch`, above); AG-UI's HTTP
   * agent, which carries every run on one computer, throws it as it came, and it was drawn word for
   * word ("Failed to fetch", WebKit's "Load failed"). Only as thrown here: words a Bot's RUN_ERROR
   * carries are the Bot's. A run that began and was then cut is `laterRunFailure`'s to say.
   */
  if (reported instanceof Error && FETCH_FAILED.test(said.trim())) {
    console.warn("OpenBot couldn't reach its backend.", said);
    return wordsHere(FAILURE_WORDS.runUnreached);
  }
  if (RUNNER_DROPPED.test(said.trim())) return TURN_INTERRUPTED;
  if (AG_UI_RULE_BROKEN.test(said)) {
    console.warn("A Bot's event stream broke AG-UI's rules.", said);
    return UNREADABLE_REPLY;
  }
  if (
    CONNECTION_CUT.test(said.trim()) ||
    BOT_CONNECTION_CUT.test(said.trim())
  ) {
    console.warn("A Bot's connection was cut part way through a turn.", said);
    return CONNECTION_CUT_OFF;
  }
  /*
   * AN ID IS NEVER SAID TO A PERSON. Words from upstream that name a thread, a run or a request by
   * its id were written for whoever debugs it ("Thread <its id> is locked", found on OpenBot
   * Cloud). They go to the console, and the person reads a sentence in plain words.
   */
  /*
   * NOR A STATUS. `HTTP 503: …` is how AG-UI's HTTP agent words a request refused, written for whoever
   * debugs it. Thrown here it is the runtime refusing the run, said above; anywhere else (a RUN_ERROR
   * that passed it on) it goes to the console the same way, and the person reads a sentence.
   */
  if (NAMES_AN_ID.test(said) || HTTP_REFUSED.test(said.trim())) {
    console.warn("A turn ended in words written for debugging.", said);
    return STOPPED_UNNAMED;
  }
  return said.trim() || FAILURE_WORDS.stoppedSilent.words;
}

/**
 * The browser's own words for a request that got nothing back, or whose answer was cut part way:
 * Chromium's "Failed to fetch" and "network error", WebKit's "Load failed" and "The network
 * connection was lost.", Firefox's "NetworkError when attempting to fetch resource." and "Error in
 * input stream".
 */
const FETCH_FAILED =
  /failed to fetch|load failed|networkerror|^network error$|network connection|^error in input stream$/i;

/** A UUID anywhere in the words: something named by its id, which is no person's to read. */
const NAMES_AN_ID =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;

/** Said in place of upstream words that named something by its id. */
export const STOPPED_UNNAMED = FAILURE_WORDS.stoppedUnnamed.words;

/**
 * Whether a run was refused because the conversation still had a run going: nothing ran, and the
 * same message sent once that run lets go is taken.
 *
 * Two shapes, one fact. Through the backend's event store, CopilotKit's client turns the runtime's
 * 409 into `AgentThreadLockedError`, "Thread <id> is locked" (`@copilotkit/core` 1.88). Over the
 * runtime's own event stream, the run ends in a RUN_ERROR with code `THREAD_ALREADY_RUNNING`,
 * "Thread already running". Built-in Bots and connected AG-UI Bots reach both the same way.
 */
export function threadBusy(reported: unknown): boolean {
  if (!reported) return false;
  if (typeof reported === "object") {
    const { code, name, message } = reported as Record<string, unknown>;
    if (code === "THREAD_ALREADY_RUNNING" || name === "AgentThreadLockedError")
      return true;
    return typeof message === "string" && THREAD_BUSY_WORDS.test(message);
  }
  return typeof reported === "string" && THREAD_BUSY_WORDS.test(reported);
}

const THREAD_BUSY_WORDS =
  /^Thread (?:\S+ )?is locked$|^Thread already running$/;

/**
 * Said where a run the conversation was still busy for can't be sent again from here: a later run
 * of a turn, or a page that only watches. The first run of a turn is not said at all; its message
 * waits as queued and goes once the conversation is free (`channel-chat.tsx`).
 */
export const THREAD_BUSY = FAILURE_WORDS.threadBusy.words;

/**
 * A fetch's own words for a connection that was cut part way: Bun's ("ECONNRESET: The socket
 * connection was closed unexpectedly. For more information, pass `verbose: true` in the second
 * argument to fetch()"), Node's ("socket hang up", "read ECONNRESET") and undici's ("terminated",
 * "other side closed"). Found on a Cloud dogfood: a Bot's connection to its model was cut, and the
 * run ended with Bun's sentence, which the conversation showed word for word, in red, with no way
 * on. Nothing in it is the person's to act on; the turn was cut off, and Continue picks it up.
 */
const CONNECTION_CUT =
  /ECONNRESET|socket connection was closed unexpectedly|^socket hang up$|^other side closed$|^terminated$/i;

/**
 * Python's words for a connection cut part way, as a Bot in Python passes them on: the socket's
 * "[Errno 54] Connection reset by peer" (httpx's `ReadError`, which the OpenAI and Anthropic SDKs
 * read with), h11's "peer closed connection without sending complete message body (incomplete
 * chunked read)" and "Server disconnected without sending a response.", and the OpenAI SDK's own
 * "Connection error.", which it raises around the first of them. Never this browser's own, so only
 * ever the Bot's connection, and never read as the backend's (`laterRunFailure`).
 *
 * FOUND ON OPENBOT CLOUD, 2026-12-03: a Bot's connection to its model was cut while it wrote a
 * Google Slides deck. A Bot in Python whose connection is cut the same way showed these words.
 */
const BOT_CONNECTION_CUT =
  /connection reset by peer|peer closed connection without sending complete message body|^server disconnected without sending a response\.?$|^connection error\.?$/i;

/**
 * Whether the server ended the turn asking the person to have the Bot carry on: a reply that came
 * back incomplete, or the connection to the Bot's model dropping part way ("The connection to Claude
 * dropped. Ask the Bot to carry on."). Those turns did work that stands, like a turn cut off here,
 * so they get the same Continue.
 */
export function asksToCarryOn(said: string): boolean {
  return /\bAsk (?:it|the Bot) to carry on\.$/.test(said.trim());
}

/**
 * The AG-UI client's own words for a stream that breaks its rules (`verifyEvents` in
 * `@ag-ui/client`): "Cannot send 'TOOL_CALL_START' event: A tool call with ID '…' is already in
 * progress. Complete it with 'TOOL_CALL_END' first.", and the same with no "event" for the rules about
 * who owns a message. Anywhere in what ended the run, which may put its own words in front.
 *
 * FOUND BY THE AG-UI CONFORMANCE SUITE. A connected Bot's adapter started one tool call twice, the
 * client refused the stream, and the run ended in those words, shown to the person word for word.
 * They name an event and a rule the person can do nothing with. The person is told what happened,
 * and the words go to the console for whoever debugs it, as `backEndUnreachable` does.
 */
const AG_UI_RULE_BROKEN = /Cannot send '[A-Z_]+'(?: event)?:/;

/**
 * Said under a turn a Bot's own stream broke: what it sent didn't follow AG-UI's rules, and the AG-UI
 * client refused it. Its work so far stands, and Continue asks it to go on.
 */
export const UNREADABLE_REPLY = FAILURE_WORDS.unreadableReply.words;

/**
 * Said under a turn cut off part way because this browser couldn't reach OpenBot's backend for its
 * next step. Its work stands.
 */
export const TURN_CUT_OFF = FAILURE_WORDS.cutOff.words;

/**
 * Said under a turn whose later run the backend answered and refused, with no sentence of its own
 * for the person. It was answering, so it is not said to have stopped. Its work stands.
 */
export const TURN_REFUSED = FAILURE_WORDS.refusedPartWay.words;

/**
 * Said when the backend answered a first run, or a join, and refused it with no sentence of its own
 * for the person: the runtime's own `{ "error": … }`, or a fault on the server. The backend was
 * reached, so "couldn't reach" would be false, and the raw body is nothing the person can act on.
 * The shared sentence every send says for OpenBot failing itself (shared/unsent-words.ts), Home's, a
 * group's and the phone's too: the chat keeps no sentence of its own for it.
 */
export const RUN_NOT_STARTED = NOT_SENT;
export const CONNECT_NOT_OPENED = FAILURE_WORDS.connectNotOpened.words;

/**
 * Said when the backend can't build the Bot a run names, though the Bot is still the person's: the
 * runtime answers "Agent not found" for a Bot whose setup it can't run on (no instructions, or an
 * address it can't use), while the API still lists the Bot and reads it back.
 *
 * FOUND ON OPENBOT CLOUD, 2026-12-03. A public Bot moved in from somebody's OpenBot Desktop had no
 * instructions. Each run of it was answered 404 "Agent not found", and the person was told OpenBot
 * couldn't reach its backend and to quit and reopen it, while the backend answered every time.
 */
export const BOT_CANNOT_RUN_MESSAGE_NOT_SENT =
  FAILURE_WORDS.botCannotRunNotSent.words;
export const BOT_CANNOT_RUN = FAILURE_WORDS.botCannotRun.words;

/**
 * Said under a turn whose run went away under it: the server running it stopped part way, and the
 * backend ended the run for it ("Runner connection dropped"). Its work stands, and Continue picks it
 * up on a server that is running.
 *
 * NOT "STOPPED ANSWERING". FOUND ON OPENBOT CLOUD, 2026-12-01: the server carrying a long turn ran
 * out of memory and was restarted, and the person read that the backend had stopped answering. It
 * had not: the backend was answering, and ended the run itself. What the person needs to know is
 * that the Bot did not choose to stop, and that what it did is kept.
 */
export const TURN_INTERRUPTED = FAILURE_WORDS.interrupted.words;

/**
 * Said under a turn whose Bot lost its connection part way, to its model or to its own endpoint: a
 * fetch's own words for a cut connection (`CONNECTION_CUT`). The Bot's, not OpenBot's backend's,
 * which was answering all along. Its work stands.
 */
export const CONNECTION_CUT_OFF = FAILURE_WORDS.connectionCutOff.words;

/**
 * How the backend's event store ends a run whose server went away under it, word for word. Found
 * with the server killed and started again in the middle of a long turn: the conversation, opened
 * again, said only "Runner connection dropped", in words nobody using OpenBot can act on.
 */
const RUNNER_DROPPED = /^Runner connection dropped\.?$/i;

/** Whether a run ended because something here aborted it: Stop, Send now, or a step held for a person. */
function aborted(reported: unknown): boolean {
  if (!reported || typeof reported !== "object") return false;
  const name = (reported as { name?: unknown }).name;
  const message = (reported as { message?: unknown }).message;
  return (
    name === "AbortError" ||
    (typeof message === "string" && /\baborted\b/i.test(message))
  );
}

/**
 * Why a later run of a turn failed in this browser, or null when there is nothing to say.
 *
 * A TURN THAT TOUCHES THE BROWSER IS SEVERAL RUNS. The first ends on a step the browser takes (it
 * saves a file), and the next run is started from here carrying that step's result. Found on a
 * person's 1.1.2 Desktop: the server stopped and started again in the middle of a long turn of file
 * saves, the next run's request was never made, and the turn ended with nothing said. Its last save
 * was drawn "Not run" only once they wrote again. A failure there was dropped as if it were Stop.
 *
 * So it is said, unless something here stopped it. A request that never reached the server does not
 * say "your message wasn't sent", as it would for a first run: the message went, and the Bot worked on
 * it, so what it did is kept and the person is told the turn was cut off.
 */
export function laterRunFailure(reported: unknown): string | null {
  if (aborted(reported)) return null;
  const said =
    reported instanceof Error
      ? reported.message
      : typeof reported === "string"
        ? reported
        : "";
  if (refusalForPerson(reported) || tooManyRuns(reported))
    return stoppedReason(reported);
  // Answered and refused: the backend was reached, so it is not said to have stopped answering.
  if (backendAnswered(reported)) {
    console.warn("OpenBot's backend refused a later run of a turn.", said);
    return TURN_REFUSED;
  }
  // Thrown here, a cut connection is this browser's own, to OpenBot's backend: not the Bot's.
  if (
    failedRequestOf(reported) !== null ||
    CONNECTION_CUT.test(said.trim()) ||
    FETCH_FAILED.test(said.trim())
  ) {
    console.warn(
      "OpenBot couldn't reach its backend part way through a turn.",
      said,
    );
    return TURN_CUT_OFF;
  }
  return stoppedReason(reported);
}

/**
 * A request to the runtime that failed, NOT passed on in its own words.
 *
 * CopilotKit's Intelligence agent writes it as `REST <mode> request failed: <whatever came back>`,
 * and what came back is the server's raw body, JSON included (`{"error":"Failed to resolve Learning
 * Container"}`), or the fetch's own words when nothing came back. Nothing in it is the person's to
 * act on, so they are told what happened in their terms (`backEndRefused` when the backend answered,
 * `backEndUnreachable` when it didn't) and the original goes to the console for whoever is debugging.
 */
const REST_REQUEST_FAILED = /^REST (\w+) request failed\b:?\s*/;

/** How AG-UI's HTTP agent words a refused request: `HTTP <status>: <the body>`, the status kept beside it. */
const HTTP_REFUSED = /^HTTP (\d{3}):\s*/;

/**
 * A request to the runtime that failed, in the words of whichever client made it, and what came back.
 *
 * TWO CLIENTS, ONE FAILURE. On OpenBot Cloud a run goes through CopilotKit's Intelligence agent,
 * which throws `REST <mode> request failed: <the body>`. On OpenBot run on one computer the runtime
 * streams each run on its own request (`/info` answers `mode: "sse"`), through AG-UI's HTTP agent,
 * which throws `HTTP <status>: <the body>` with the status kept on the error. Only the first was read,
 * so the same refused run said "Your message wasn't sent" with Try again on Cloud, and "HTTP 503: …"
 * with no way on, on one computer.
 *
 * AG-UI's HTTP agent words a join's failure the same way as a run's. A conversation says one only for
 * a turn waiting on its reply, so it is read as the run's. Only as thrown, status and all: words a
 * RUN_ERROR carries are not a request (`stoppedReason`).
 */
function failedRequestOf(
  reported: unknown,
): { request: "run" | "connect"; body: string } | null {
  const said = errorText(reported).trim();
  const rest = REST_REQUEST_FAILED.exec(said);
  if (rest)
    return {
      request: rest[1] === "run" ? "run" : "connect",
      body: said.slice(rest[0].length),
    };
  const http = HTTP_REFUSED.exec(said);
  if (
    http &&
    reported instanceof Error &&
    typeof (reported as Error & { status?: unknown }).status === "number"
  )
    return { request: "run", body: said.slice(http[0].length) };
  return null;
}

/** The body of a failed request the runtime's client reported, parsed, or null when there is none. */
function refusedBody(reported: unknown): unknown {
  const failed = failedRequestOf(reported);
  if (!failed) return null;
  try {
    return JSON.parse(failed.body);
  } catch {
    return null;
  }
}

/**
 * A run refused for want of a plan opens the dialog that says why (`lib/plan/card-needed.ts`), on
 * top of the sentence said under the turn, so a run no screen checked first still tells the person.
 * Through Intelligence the refusal is the problem in the client's words; over the plain event stream
 * the error keeps the response's status, 402.
 */
function notePlanRefusal(reported: unknown): void {
  const status =
    reported instanceof Error
      ? (reported as Error & { status?: unknown }).status
      : undefined;
  const body = refusedBody(reported);
  if (isPlanRequired(body)) showCardNeeded(body);
  else if (status === 402) showCardNeeded({});
}

/** Where OpenBot's own problems (RFC 9457) say what kind they are: `https://open.bot/errors/<code>`. */
const OPENBOT_PROBLEM = "https://open.bot/errors/";

/**
 * Whether a run failed because OpenBot's server refused it for the person, on a rule they can't
 * change by sending again (a model their teams don't allow, a switch an admin turned off, a card
 * the organization needs): its own problem, with a sentence for them. See `refusalForPerson`.
 */
export function refusedForPerson(reported: unknown): boolean {
  return refusalForPerson(reported) !== null;
}

/**
 * The sentence OpenBot's server wrote for the person, when a REST failure is its refusal.
 *
 * The server refuses a run it may not start (an admin's model allowlist, a switch that is off) with
 * a problem whose `type` is OpenBot's own and whose `detail` is written for the person. The client
 * throws that body as it came, the status gone, so the body has to say itself that it is one: an
 * OpenBot problem, about the request (4xx), with a `detail`. Anything else, a raw `{ error }`
 * included, is not, and is still the backend failing.
 */
function refusalForPerson(reported: unknown): string | null {
  const body = refusedBody(reported);
  if (!body || typeof body !== "object") return null;
  const { type, status, detail } = body as Record<string, unknown>;
  return typeof type === "string" &&
    type.startsWith(OPENBOT_PROBLEM) &&
    typeof status === "number" &&
    status >= 400 &&
    status < 500 &&
    // Too many requests is not a rule: sent again later, the run goes (`tooManyRuns`).
    status !== TOO_MANY_REQUESTS &&
    typeof detail === "string" &&
    detail.trim()
    ? detail.trim()
    : null;
}

/**
 * A run the runtime refused because the person asked too much of OpenBot at once (429), as the
 * refusal the app's own client would have made of it: its server's sentence ({@link BUSY} when it
 * sent none), so it is drawn calmly, as a 503 hold is (lib/load-failure.tsx). Undefined otherwise.
 *
 * Through Intelligence the client throws the problem as `REST run request failed: <the body>`; over
 * the plain event stream, AG-UI's HTTP agent throws `HTTP 429: <the body>` with the status kept. The
 * body was read as the person's own refusal before (`refusalForPerson`), so it was said in red under
 * the message, for good, as if sending it again could never work.
 */
export function tooManyRuns(reported: unknown): ClientError | undefined {
  const said =
    reported instanceof Error
      ? reported.message
      : typeof reported === "string"
        ? reported
        : "";
  const status =
    reported instanceof Error
      ? (reported as Error & { status?: unknown }).status
      : undefined;
  const http = HTTP_REFUSED.exec(said.trim());
  let body = refusedBody(reported);
  if (body === null && http) {
    try {
      body = JSON.parse(said.trim().slice(http[0].length));
    } catch {
      body = null;
    }
  }
  const problem =
    body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const refused =
    problem?.status === TOO_MANY_REQUESTS ||
    status === TOO_MANY_REQUESTS ||
    http?.[1] === String(TOO_MANY_REQUESTS);
  if (!refused) return undefined;
  const detail =
    typeof problem?.detail === "string" && problem.detail.trim()
      ? problem.detail.trim()
      : undefined;
  return new ClientError(
    detail ?? BUSY,
    TOO_MANY_REQUESTS,
    typeof problem?.code === "string" ? problem.code : undefined,
    problem ?? undefined,
  );
}

/**
 * Whether a failed request (`failedRequestOf`) is the backend's own answer.
 *
 * The client throws what came back after its prefix: the body of the answer, else its status text,
 * else the fetch's own words. The backend answers in JSON, its refusals and its faults alike. A
 * fetch that failed ("Failed to fetch", Safari's "Load failed"), a proxy's page in front of a backend
 * that is down, or a status text alone is the backend not answering.
 */
function backendAnswered(reported: unknown): boolean {
  const body = refusedBody(reported);
  const kept =
    reported instanceof Error
      ? (reported as Error & { status?: unknown }).status
      : undefined;
  // The status, where AG-UI's HTTP agent kept it, is read as every send reads one (shared rule).
  if (typeof kept === "number") return openBotAnswered(kept, body ?? null);
  return typeof body === "object" && body !== null && !Array.isArray(body);
}

/** Whether a failed request is the runtime's answer for a Bot it has not built for this person. */
function agentNotFound(reported: unknown): boolean {
  const body = refusedBody(reported);
  return (
    typeof body === "object" &&
    body !== null &&
    (body as { error?: unknown }).error === "Agent not found"
  );
}

/**
 * A FIRST RUN THE SERVER REFUSED WITH A SENTENCE FOR THE PERSON, said as every other send says it
 * (`unsentSaid`, lib/channels/unsent.ts): the server's sentence, or its refusal for good by its code.
 * Undefined where the answer carries no problem with a `detail` (the runtime's own `{ "error": … }`, a
 * proxy's page, no answer), which `backEndRefused` and `backEndUnreachable` say, and for a refusal
 * for the person (`refusalForPerson`), said under the message it refused.
 *
 * The run's request goes through the runtime's client, not the app's, so its refusal is rebuilt as
 * the app's client would have thrown it: the status AG-UI's HTTP agent keeps, or the problem's own
 * through Intelligence's, its code, and the problem itself.
 *
 * Only OpenBot's own problem (its `type` under {@link OPENBOT_PROBLEM}) on a status the shared rule
 * says in the server's words (`saysServerSentence`) is a sentence for the person; on this path that
 * is a refusal for now (503), since a 4xx is said as a refusal for the person (`refusalForPerson`) and
 * a 429 as a hold (`tooManyRuns`) before it. A plain problem (`about:blank`) on this path is the backend passing on its own
 * words ("Failed to resolve Learning Container"), written for whoever debugs it; a server error (500)
 * is one OpenBot didn't expect, and a gateway's (502, 504) is not OpenBot's at all. None says anything
 * the person can act on, so each is said as the backend not starting the turn.
 *
 * SEEN IN REAL USE: a Bot's main chat whose run the server refused 503 with its own
 * sentence said "OpenBot's backend couldn't start this turn..." in its place, while a group and Home,
 * whose sends go through the app's client, said the sentence. FOUND ON THE FUSE: a 500 OpenBot problem
 * then said its own words ("Couldn't start the run."), because only the unexpected error's code was
 * kept out, and desktop-problems.test.ts went red.
 */
function runUnsent(reported: unknown): RunFailure | undefined {
  if (refusalForPerson(reported)) return undefined;
  const body = refusedBody(reported);
  if (!body || typeof body !== "object" || Array.isArray(body))
    return undefined;
  const problem = body as Record<string, unknown>;
  if (
    typeof problem.type !== "string" ||
    !problem.type.startsWith(OPENBOT_PROBLEM)
  )
    return undefined;
  const detail =
    typeof problem.detail === "string" ? problem.detail.trim() : "";
  const kept =
    reported instanceof Error
      ? (reported as Error & { status?: unknown }).status
      : undefined;
  const status =
    typeof kept === "number"
      ? kept
      : typeof problem.status === "number"
        ? problem.status
        : undefined;
  // A sign-in's refusal and OpenBot failing itself (a server error, a gateway's) say no words of
  // theirs: the shared rule, as every other send says it.
  if (!detail || status === undefined || !saysServerSentence(status))
    return undefined;
  return unsentSaid(
    new ClientError(
      detail,
      status,
      typeof problem.code === "string" ? problem.code : undefined,
      { ...problem, detail },
    ),
  ).ending;
}

/**
 * A REST failure the backend answered, said in the person's terms: it was reached, and it could not
 * start what was asked. The body goes to the console for whoever is debugging. Null when the backend
 * did not answer, which `backEndUnreachable` says.
 */
function backEndRefused(reported: unknown): string | null {
  const failed = failedRequestOf(reported);
  if (!failed || !backendAnswered(reported)) return null;
  console.warn("OpenBot's backend refused the request.", errorText(reported));
  // A message's send says it by the rule every send says it by, never in words of the chat's own.
  return failed.request === "run"
    ? unsentSentence({ reached: true }, pageSurface(), "message")
    : CONNECT_NOT_OPENED;
}

/**
 * Said in a browser when a run's request never reached OpenBot's backend: what every send says when
 * nothing answered it (shared/unsent-words.ts), Home's, a group's and OpenBot Mobile's too. OpenBot
 * Desktop's window says its own words (`wordsHere`).
 */
export const RUN_UNREACHED = FAILURE_WORDS.runUnreached.words;

function backEndUnreachable(reported: unknown): string | null {
  const failed = failedRequestOf(reported);
  if (!failed) return null;
  console.warn("OpenBot couldn't reach its backend.", errorText(reported));
  return wordsHere(
    failed.request === "run"
      ? FAILURE_WORDS.runUnreached
      : FAILURE_WORDS.connectUnreached,
  );
}

/**
 * The request the runtime refused or never made, when that is what was reported and the Bot having
 * been taken away could be why. Null for everything else, a Bot's own failure included.
 *
 * The two ways a run travels report it differently. Through Intelligence, the client throws a plain
 * `Error` reading `REST <mode> request failed: <the body>`, its `cause` another plain `Error` with
 * the body as its message: the status and the response are gone by then, so any such failure may be
 * a refusal. Over the plain event stream, AG-UI's HTTP agent throws an error that keeps the
 * response's `status`, and only a 404 is the runtime saying the Bot is not one of this person's.
 */
function refusedRequest(reported: unknown): "run" | "connect" | null {
  const said =
    reported instanceof Error
      ? reported.message
      : typeof reported === "string"
        ? reported
        : "";
  // The server already said why, for the person: nothing to ask it again.
  if (refusalForPerson(reported)) return null;
  const rest = REST_REQUEST_FAILED.exec(said.trim())?.[1];
  if (rest) return rest === "run" ? "run" : "connect";
  const status =
    reported instanceof Error
      ? (reported as Error & { status?: unknown }).status
      : undefined;
  // 503: OpenBot may be holding off, which only the server can say (see `askAboutBot`). 429: too many
  // requests for now, said calmly (`tooManyRuns`).
  return status === 404 || status === 503 || status === TOO_MANY_REQUESTS
    ? "run"
    : null;
}

/** What a person reads when the Bot they were talking to is not one they can use any more. */
export const BOT_NOT_SHARED_MESSAGE_NOT_SENT =
  FAILURE_WORDS.botNotSharedNotSent.words;
export const BOT_NOT_SHARED = FAILURE_WORDS.botNotShared.words;

/**
 * Why a run failed, when the failure may be the Bot having been taken away and not the back end.
 *
 * A person in a conversation with a Bot shared with their team is taken out of the team. Their next
 * message is refused, rightly: the runtime answers the run request 404, because the Bot is not one of
 * theirs. Through Intelligence the runtime client reports that exactly as it reports a back end
 * that is down (see `refusedRequest`), so the person was told OpenBot couldn't reach its back end
 * and to quit and reopen it, which was false and could not help.
 *
 * So the server is asked: the Bot is read again through the API, and only its own "not found" (404)
 * says the Bot is not theirs any more. A read that fails any other way, or a Bot that is still
 * there, leaves the sentence as it was, so a network failure and a server that broke are still
 * called what they are.
 *
 * Never rejects: this is the sentence for a failure, and has to come back with one.
 */
export async function failedRunReason(
  reported: unknown,
  botId: string,
  noLongerUsable: (botId: string) => Promise<boolean> = botNoLongerUsable,
): Promise<RunFailure> {
  // Too many requests for now: the server already said so, and asking it about the Bot is one more.
  const busy = tooManyRuns(reported);
  if (busy) return busy;
  // The server's own sentence, with its code and whether sending again can pass, where it gave one.
  const said: RunFailure = runUnsent(reported) ?? {
    message: stoppedReason(reported),
  };
  const request = refusedRequest(reported);
  if (!request) return said;
  const asked = await askAboutBot(botId, noLongerUsable);
  if (asked.held) return asked.held;
  /*
   * Neither goes if sent again until somebody changes something, so neither offers Try again: the
   * Bot read back as not found (the API's own code for it), or one the runtime can't build.
   */
  if (asked.gone)
    return {
      message:
        request === "run" ? BOT_NOT_SHARED_MESSAGE_NOT_SENT : BOT_NOT_SHARED,
      code: BOT_NOT_FOUND,
      retryable: false,
    };
  /*
   * Still theirs, the server says, and the runtime has no such Bot to run: it can't build it from the
   * setup it has. Said only when the server answered both, so a read that failed keeps the sentence
   * it had.
   */
  if (asked.known && agentNotFound(reported))
    return {
      message:
        request === "run" ? BOT_CANNOT_RUN_MESSAGE_NOT_SENT : BOT_CANNOT_RUN,
      retryable: false,
    };
  return said;
}

/** The API's code for a Bot the person can't use: not there, or not shared with them (getBot's 404). */
export const BOT_NOT_FOUND = "BOT_NOT_FOUND";

/**
 * WHETHER A SEND WHOSE TURN NEVER BEGAN (no RUN_STARTED) OFFERS TRY AGAIN, whichever way it travelled:
 * unless its failure says sending it again can't go until somebody changes something, by the server's
 * `retryable: false` or by a code that means so (lib/channels/send-refused.ts). A failure with neither
 * (the backend out of reach, the runtime refusing the run, a connected Bot nobody answers at) may pass
 * if sent again, so it offers Try again. Decided by the code, never by the words, which change with
 * the copy.
 *
 * NOR A REFUSAL WHOSE WAY ON IS A NEW CONVERSATION (`NEEDS_NEW_CONVERSATION`): the provider turned
 * the conversation down as too long or too large, so the same conversation sent again is turned down
 * again, and the notice offers New conversation instead, as its sentence says. SEEN IN REAL
 * USE: "Start a new conversation" sat beside a Try again. For a chat too long, Claude's help
 * says to start a new conversation (support.claude.com/en/articles/12466728) and Cursor's staff a
 * new chat (forum.cursor.com/t/147107), never to send the same one again.
 */
export function sendsAgain(failure: {
  readonly code?: string;
  readonly retryable?: boolean;
  readonly refusalKind?: string;
}): boolean {
  return (
    failure.retryable !== false &&
    !refusedForGood(failure.code) &&
    !NEEDS_NEW_CONVERSATION.has(failure.refusalKind ?? "")
  );
}

/**
 * The server's refusal kinds (`metadata.refusalKind`) whose sentence asks for a new conversation:
 * the conversation itself is what the provider can't take.
 */
export const NEEDS_NEW_CONVERSATION: ReadonlySet<string> = new Set([
  "too_long",
  "too_large",
]);

/** What a reported failure says, as `stoppedReason` reads it. */
function errorText(reported: unknown): string {
  return reported instanceof Error
    ? reported.message
    : typeof reported === "string"
      ? reported
      : "";
}

/**
 * Why a later run of a turn failed (`laterRunFailure`), once the server has been asked whether it is
 * holding off. Its sentence otherwise: the Bot being taken away is not asked about part way through a
 * turn, as it never was.
 */
export async function laterRunReason(
  reported: unknown,
  said: string,
  botId: string,
  noLongerUsable: (botId: string) => Promise<boolean> = botNoLongerUsable,
): Promise<Failure> {
  if (!requestNotMade(reported)) return { message: said };
  const busy = tooManyRuns(reported);
  if (busy) return busy;
  const asked = await askAboutBot(botId, noLongerUsable);
  return asked.held ?? { message: said };
}

/**
 * The server asked about the Bot whose run was refused: whether it is gone, or whether OpenBot is
 * holding off for now.
 *
 * THE RUNTIME'S CLIENT LOSES A HOLD. While OpenBot moves an organization, or its database is briefly
 * out of reach, the runtime refuses a run 503 with the server's sentence and `Retry-After`, as every
 * address does. CopilotKit's client (`@copilotkit/core` 1.88.0, and still in 1.90.2) throws that as `REST run request failed: <the body>`, the status and the headers gone, and AG-UI's
 * HTTP agent keeps the status but not the headers. So the person was told OpenBot couldn't reach its
 * backend, in red. The app's own client keeps both, so the Bot is read through it: a read refused
 * with a hold is the same hold, and its sentence is said calmly (lib/load-failure.tsx).
 */
async function askAboutBot(
  botId: string,
  noLongerUsable: (botId: string) => Promise<boolean>,
): Promise<
  | { gone: boolean; known: boolean; held?: undefined }
  | { held: Failure; gone?: undefined; known?: undefined }
> {
  try {
    return { gone: await noLongerUsable(botId), known: true };
  } catch (error) {
    return isHeld(error)
      ? { held: error as Failure }
      : { gone: false, known: false };
  }
}

/** Whether a failure is one `failedRunReason` may have a truer sentence for. */
export function requestNotMade(reported: unknown): boolean {
  return refusedRequest(reported) !== null;
}

/**
 * The code OpenBot's server puts on the RUN_ERROR of a run its Bot's engine couldn't take ("… can't
 * run because OpenBot's LangGraph engine isn't answering"). The server keeps that turn as a refused
 * one (`listRefusedTurns`, code BOT_ENGINE_UNAVAILABLE), so it is drawn as a refusal is: under the
 * message it refused, for good, not as the last turn's ending, which the next turn clears.
 */
export const BOT_ENGINE_UNAVAILABLE = "BOT_ENGINE_UNAVAILABLE";

/**
 * Why a turn ended, as a conversation keeps it to draw under the turn: its sentence, and the code
 * the RUN_ERROR that ended it carried, where one says what the person can do about it
 * (`BOT_KEY_REFUSED`: the Bot's agent refused its key, and the way on is the Bot's Key setting).
 */
export type RunFailure = Failure & {
  readonly code?: string;
  /**
   * What the Bot itself said when it failed, drawn under the sentence behind a collapsed "Details"
   * (`runErrorDetails`). The sentence is OpenBot's, naming the Bot; these are the Bot's own words.
   */
  readonly details?: string;
  /**
   * What the server calls the refusal that ended it, whichever Bot ran it (`runRefusalKind`): how the
   * AI connection's card knows the turn ended for the reason it is about.
   */
  readonly refusalKind?: string;
  /**
   * False where sending the same message again can't go until somebody changes something, as the
   * server's problems say it (`retryable`): no Try again (channel-chat.tsx `sendsAgain`).
   */
  readonly retryable?: boolean;
  /**
   * The run may have started on the work before it failed: it did something first (a step, a tool
   * call, reasoning, state, an event of its own), or its way to the Bot or its model was cut off, or
   * its reason can't tell a refused call from one cut off part way (`mayHaveStarted`). Its message is
   * never run again from the start, as OpenBot's server holds too: the notice says to check instead
   * of offering Try again (channel-chat.tsx `failedTurn`).
   *
   * False only where the run's events were heard from its start and it did nothing: the one failed
   * run that offers Try again. ABSENT IS NOT FALSE: a failure read without its run's events (the join
   * that would replay them failed, or hadn't answered, and the server's record says only that it
   * failed) can't say, and is said as one that may have started. SEEN IN REAL USE, IN WEBKIT: after
   * a reload whose join failed, a turn that had run a step said "start a new conversation" with no
   * word to check first.
   */
  readonly mayHaveStarted?: boolean;
};

/** Said under a failed turn that may have started on the work, where Try again would run it twice. */
export const MAY_HAVE_STARTED = FAILURE_WORDS.mayHaveStarted.words;

/**
 * The server's sentence for a connected Bot that failed on its own side ends by telling the person to
 * send their message again. Beside a Try again that does it, that sentence is said twice; where the
 * turn may have started, it is the wrong thing to do. So it is taken off in both, and kept where the
 * notice offers neither.
 */
const SEND_AGAIN = " Send your message again to try again.";

/** `message` without its closing "send your message again" sentence (`SEND_AGAIN`). */
export function withoutSendAgain(message: string): string {
  return message.endsWith(SEND_AGAIN)
    ? message.slice(0, -SEND_AGAIN.length)
    : message;
}

/**
 * `ending` saying `message` instead. The same value where the words don't change, and never a copy
 * of an Error: an ending kept as the server's own error (OpenBot holding off, a refusal) is told
 * apart by its class (`isHeld`, `instanceof`), and a spread copy is a plain object that loses it, so
 * a hold was drawn as a failure, in red. An Error keeps its own words.
 */
export function endingSaying<T extends object & { message: string }>(
  ending: T,
  message: string,
): T {
  if (ending instanceof Error || message === ending.message) return ending;
  return { ...ending, message };
}

/**
 * Whether a run that ended in this RUN_ERROR, having got as far as `work` (`workAfter`), may have
 * started on the work: the one rule OpenBot's server reads too (`@openbot/shared/run-work`).
 */
export function mayHaveStarted(event: unknown, work: RunWork): boolean {
  const metadata =
    event && typeof event === "object"
      ? (event as { metadata?: { failureReason?: unknown } | null }).metadata
      : undefined;
  const reason = metadata?.failureReason;
  const kind = runRefusalKind(event);
  return runMayHaveStarted(work, {
    ...(kind ? { kind } : {}),
    ...(typeof reason === "string" ? { reason } : {}),
  });
}

/** The refusals of the conversation as it is: the same message sent again is refused again. */
const REFUSED_AGAIN_KINDS: ReadonlySet<string> = new Set([
  "malformed_request",
  "too_long",
  "message_too_long",
  "too_large",
]);

/** A sentence that tells the person to start a new conversation, not one that says when they might. */
const SAYS_START_NEW = /(?:^|[.!?:]\s+)Start a new conversation\b/;

/**
 * Whether sending the same message again would only be refused again, so its notice never offers Try
 * again: its own sentence says the way on (New conversation, where it asks for one). By the refusal's
 * kind, or by the sentence where a Bot's failure names no kind.
 */
export function refusedAgain(ending: RunFailure): boolean {
  return (
    (ending.refusalKind !== undefined &&
      REFUSED_AGAIN_KINDS.has(ending.refusalKind)) ||
    SAYS_START_NEW.test(ending.message)
  );
}

/**
 * `ending`, with whether its run may have started as the run's own events say it, where the ending is
 * the server's word for a run this page had not heard end (`ofRun`). The server says why a run
 * failed, never what it did first. So until this page has heard that run (`heard`, by its id), the
 * ending is `unheard`: taken as nothing done, a turn that had done its work offered Try again on a
 * slow link. Once the events arrive, they decide.
 * What they know of it is carried (`RunFailure.mayHaveStarted`, false only where they were heard from
 * the run's start), with either saying it did winning. Where they can't say, it stays unknown, and is
 * said as one that may have started.
 */
export function asItsRunSays(
  ending: TurnEnding,
  heard: { runId: string | null; ending: TurnEnding | null },
): TurnEnding {
  if (ending.ofRun === undefined) return ending;
  if (heard.runId !== ending.ofRun || heard.ending === null)
    return { ...ending, unheard: true };
  const started = heard.ending.mayHaveStarted;
  if (started === undefined || ending.mayHaveStarted === true) return ending;
  return { ...ending, mayHaveStarted: started };
}

/**
 * The Bot's own words a RUN_ERROR carries under OpenBot's sentence, if any: `metadata.botSaid`,
 * which OpenBot's server puts there when a connected Bot fails on its own side. A Bot's message may
 * be the Bot talking to the person, so it is kept, collapsed, rather than dropped.
 */
export function runErrorDetails(event: unknown): string | undefined {
  const metadata =
    event && typeof event === "object"
      ? (event as { metadata?: unknown }).metadata
      : undefined;
  const said =
    metadata && typeof metadata === "object"
      ? (metadata as { botSaid?: unknown }).botSaid
      : undefined;
  return typeof said === "string" && said.trim() ? said.trim() : undefined;
}

/** The code a RUN_ERROR carries, if it carries one. */
export function runErrorCode(event: unknown): string | undefined {
  const code =
    event && typeof event === "object"
      ? (event as { code?: unknown }).code
      : undefined;
  return typeof code === "string" && code ? code : undefined;
}

/** The kind of refusal a RUN_ERROR says it was (`metadata.refusalKind`), if it says one. */
export function runRefusalKind(event: unknown): string | undefined {
  const metadata =
    event && typeof event === "object"
      ? (event as { metadata?: unknown }).metadata
      : undefined;
  const kind =
    metadata && typeof metadata === "object"
      ? (metadata as { refusalKind?: unknown }).refusalKind
      : undefined;
  return typeof kind === "string" && kind ? kind : undefined;
}

/** Whether a RUN_ERROR ended a turn the server keeps as refused (`BOT_ENGINE_UNAVAILABLE`). */
export function refusedRun(event: unknown): boolean {
  return (
    !!event &&
    typeof event === "object" &&
    (event as { code?: unknown }).code === BOT_ENGINE_UNAVAILABLE
  );
}

/**
 * How the last run in a thread's history ended, heard while the history is replayed.
 *
 * THE FAILURE IS NOT IN THE MESSAGES. A run that fails ends with a RUN_ERROR, which is an event, and
 * a thread's stored messages are only what was said. So a reload, or coming back later, showed the
 * person's message with nothing under it and no sign the run had failed.
 *
 * THE EVENT IS KEPT, THOUGH. The runtime stores every run's events, its terminal one included, and
 * joining the thread replays them to this browser run after run: the Intelligence gateway from its
 * event store, the in-memory runner from its own. That replay is the record of how each run ended,
 * in the words that ended it, so it is read here rather than kept a second time somewhere else.
 *
 * ONLY THE LAST RUN COUNTS. A run that started after a failure supersedes it, whatever came of it:
 * one that answered makes the failure old news, and one still going is not over yet.
 *
 * A STOP IS NOT A FAILURE, and needs nothing special: a run the person stopped ends with
 * RUN_FINISHED, outcome cancelled, as the runtime records it.
 *
 * NOR IS A REFUSED TURN (`refusedRun`). The server keeps it, and it is drawn under its message from
 * that record; read here too, it was said twice after a reload, the second time at the bottom.
 *
 * NOTHING WHEN THE REPLAY BROKE. A connect that failed part way may have stopped after an old failure
 * and before the run that answered it, and a stale failure is worse than none. The caller drops the
 * answer the same way when the join ran out of time.
 *
 * STILL GOING IS HEARD TOO. A run the replay started and has not ended is a turn the Bot is answering
 * now, and the join is what carries the rest of it to this screen (see `joinWithin`).
 *
 * Subscribe before the connect starts: the agent hands a connect the subscribers it has then.
 */
export function followLastRun(agent: Pick<AbstractAgent, "subscribe">): {
  /** The last run's failure, in its own words, or null when it did not fail. */
  failure: () => string | null;
  /** The code the last run's RUN_ERROR carried, so a reload draws the way on a live turn drew. */
  failureCode: () => string | undefined;
  /**
   * How the last run ended, when it ended without finishing: it failed, its model declined, or it
   * was stopped. Null when it finished, is still going, or the replay broke. See `TurnEnding`.
   */
  ending: () => TurnEnding | null;
  /**
   * The person's message the last run answered, as the agent held it when the run ended: the turn
   * `ending` is about. Null when it ended with no message of the person's before it.
   */
  endedAfter: () => string | null;
  /**
   * The last message the agent held when the last run ended: what it left on screen. Anything after
   * it came of the turn later (the server carried the turn on, read back from the stored thread), and
   * `ending` is no longer how the turn ended.
   */
  endedOn: () => string | null;
  /** Whether the last run the join has heard of started and has not ended yet. */
  running: () => boolean;
  /** The id of the last run the join heard start, to ask the server how it ended. */
  runId: () => string | null;
  /**
   * Whether the replay broke: the join failed, at its start or part way, so nothing it heard is the
   * record of how the last run ended, and the server is asked instead, as for a join out of time.
   */
  broke: () => boolean;
  stop: () => void;
} {
  let failure: string | null = null;
  let code: string | undefined;
  // The Bot's own words under the sentence (`RunFailure.details`).
  let details: string | undefined;
  let refusalKind: string | undefined;
  let kind: EndingKind | null = null;
  // When the turn goes on by itself, as the RUN_ERROR said (`TurnEnding.resumesAt`).
  let resumes: number | undefined;
  // How far the last run got before it ended, and so whether it may have started.
  let work = NO_WORK;
  /*
   * Whether the run that ended may have started on the work: true, false only where its events were
   * heard from its start and it did nothing, undefined where that isn't known (`RunFailure`).
   */
  let started: boolean | undefined;
  // The words of the RUN_ERROR that ended the last run, as it came: see `onRunFailed` below.
  let said: string | null = null;
  let broken = false;
  let running = false;
  let runId: string | null = null;
  let after: string | null = null;
  let on: string | null = null;
  const lastOf = (messages: unknown): string | null =>
    Array.isArray(messages)
      ? ((messages.at(-1) as { id?: string } | undefined)?.id ?? null)
      : null;
  const asked = (messages: unknown): string | null =>
    Array.isArray(messages)
      ? ((
          messages.findLast(
            (message: { role?: unknown }) => message?.role === "user",
          ) as { id?: string } | undefined
        )?.id ?? null)
      : null;
  const subscription = agent.subscribe({
    /*
     * A new run or join after a replay that broke: what that replay left is no record of how the
     * last run ended (it may have stopped at an old run's end), so nothing is known until this one
     * says. Brought back as it was, a failure half way through a long thread's replay was said under
     * its answer once the next join began.
     */
    onRunInitialized: () => {
      if (!broken) return;
      broken = false;
      failure = null;
      code = undefined;
      details = undefined;
      refusalKind = undefined;
      kind = null;
      resumes = undefined;
      started = undefined;
      said = null;
      after = null;
      on = null;
    },
    onRunStartedEvent: ({ event }) => {
      failure = null;
      code = undefined;
      details = undefined;
      refusalKind = undefined;
      kind = null;
      resumes = undefined;
      said = null;
      // A subagent's start is this run's work, never a run with nothing done (`workAfter`).
      work = workAfter(NO_WORK, event);
      started = undefined;
      running = true;
      runId = startedRunId(event) ?? runId;
    },
    onEvent: ({ event }) => {
      work = workAfter(work, event);
    },
    onRunFinishedEvent: ({ event, messages }) => {
      failure = null;
      code = undefined;
      details = undefined;
      refusalKind = undefined;
      resumes = undefined;
      said = null;
      // Stopped on the server, by the person or by anybody else: the runtime ends it so.
      kind = cancelled(event) ? "stopped" : null;
      after = asked(messages);
      on = lastOf(messages);
      running = false;
    },
    onRunErrorEvent: ({ event, messages }) => {
      const refused = refusedRun(event);
      failure = refused ? null : stoppedReason(event?.message);
      code = refused ? undefined : runErrorCode(event);
      details = refused ? undefined : runErrorDetails(event);
      refusalKind = refused ? undefined : runRefusalKind(event);
      kind = refused ? null : runErrorEnding(event);
      resumes = refused ? undefined : resumesAtOf(event, Date.now());
      /*
       * Known to have done nothing only where this run's start was heard: a replay that began part
       * way, or brought only the run's end, can't say what came before it.
       */
      started =
        !refused && mayHaveStarted(event, work)
          ? true
          : running || refused
            ? false
            : undefined;
      said = typeof event?.message === "string" ? event.message : "";
      after = asked(messages);
      on = lastOf(messages);
      running = false;
    },
    onRunFailed: ({ error }) => {
      /*
       * THE RUNTIME'S CLIENT FAILS A RUN AFTER ITS RUN_ERROR, IN THE SAME WORDS (`@copilotkit/core`,
       * `createThreadNotifications`: a run's stream errors with the RUN_ERROR's message once it is
       * through). That is the same ending heard twice, not a replay that broke part way. Taken for
       * one, it threw the RUN_ERROR away, and a conversation opened again, whose join is sent only
       * what is new, had nothing to say about how its last run ended. Found on staging in the
       * ChatGPT parity run (DB52): a refusal at the end of a five-minute turn, and nothing on screen.
       */
      if (!running && said !== null && errorText(error) === said) return;
      broken = true;
      running = false;
    },
  });
  const ending = (): TurnEnding | null => {
    if (broken || kind === null) return null;
    if (kind === "stopped") return { message: TURN_STOPPED, ending: "stopped" };
    if (failure === null) return null;
    return {
      message: failure,
      ending: kind,
      ...(code ? { code } : {}),
      ...(details ? { details } : {}),
      ...(refusalKind ? { refusalKind } : {}),
      ...(resumes !== undefined ? { resumesAt: resumes } : {}),
      ...(started !== undefined ? { mayHaveStarted: started } : {}),
    };
  };
  return {
    failure: () => (broken ? null : failure),
    failureCode: () => (broken || failure === null ? undefined : code),
    ending,
    endedAfter: () => after,
    endedOn: () => on,
    running: () => !broken && running,
    runId: () => runId,
    broke: () => broken,
    stop: () => subscription.unsubscribe(),
  };
}

/**
 * The kinds of ending a turn can have, each said its own way under the turn: the run failed, the
 * model declined to answer, or the run was stopped (by the person, or on the server).
 */
export type EndingKind = "failed" | "declined" | "stopped";

/**
 * How a turn ended, as the notice under it says: the sentence, the RUN_ERROR's code where it carried
 * one, and the kind of ending. A failure with no kind is a failure.
 */
export type TurnEnding = RunFailure & {
  readonly ending?: EndingKind;
  /**
   * When the turn goes on by itself (`Date.now()` time): a usage limit that said when it resets,
   * whose turn the server takes up again then (`resumesAtOf`). The notice says when, with Stop, and
   * no Carry on.
   */
  readonly resumesAt?: number;
  /** The run this is the ending of, where the server was asked for it (`run-failure.ts`). */
  readonly ofRun?: string;
  /** What its run did first hasn't been heard here, so it may have started (`asItsRunSays`). */
  readonly unheard?: boolean;
};

// Said under a turn stopped before the Bot finished (`quiet-run.ts`, which asks the server too).
export { TURN_STOPPED };

/**
 * What kind of ending a RUN_ERROR is. The model declining to answer (its provider's safety checks
 * refused the request) is said as the model declining, never as the Bot being interrupted: the
 * server says so in the RUN_ERROR's `metadata.refusalKind`, whatever Bot ran it. Anything else is
 * the run failing.
 */
export function runErrorEnding(event: unknown): EndingKind {
  return runRefusalKind(event) === "declined" ? "declined" : "failed";
}

/**
 * Whether a RUN_FINISHED says its run was stopped (AG-UI's `cancelled` outcome), read by the one rule
 * the phone reads it by too (shared/turn-stopped.ts).
 */
const cancelled = runCancelled;

/**
 * Watch one Bot's runs and hold on to the reason the last one ended, if it ended badly.
 *
 * Bound by agent id rather than handed an agent, so a caller that only renders the packaged chat
 * does not have to reach for one: `useAgent` returns the same shared instance the chat itself binds
 * to, so this watches exactly the runs that chat starts.
 *
 * Cleared when the next run begins rather than on a timer. A sentence about a turn that is over
 * should stay until there is something newer to look at, and the person deciding when that is is the
 * one who sends the next message.
 */
export function useStoppedTurn(agentId: string): Failure | null {
  const { agent } = useAgent({ agentId });
  const [stopped, setStopped] = useState<Failure | null>(null);

  useEffect(
    () => watchStoppedTurn(agent, agentId, setStopped),
    [agent, agentId],
  );
  // A hold is about now: said until the organization answers again, then gone (lib/held-ends.ts).
  useClearWhenHoldEnds(stopped, () =>
    setStopped((shown) => (shown === stopped ? null : shown)),
  );

  return stopped;
}

/** The request id the problem body of a failed run carries (`REST run request failed: {…}`), if any. */
export function failureRequestId(reported: unknown): string | undefined {
  return problemRequestId(refusedBody(reported));
}

/**
 * A run that failed is kept for the troubleshooting logs, and inside OpenBot Desktop handed to its
 * log, as the sentence the person was shown, with the server's request id when the failure carried
 * one. The runtime's own requests do not go through `lib/client.ts`, so this is how a broken reply
 * reaches the logs.
 *
 * Recorded whenever the sentence is shown. Opening a conversation replays how its last run ended,
 * with nothing that tells the replay from a run failing now, so a failure shown again is recorded
 * again, at the time it was shown.
 */
function recordFailedRun(sentence: string, reported: unknown): void {
  const requestId = failureRequestId(reported);
  recordProblem({
    kind: "run",
    message: sentence,
    ...(requestId ? { requestId } : {}),
  });
}

/**
 * What `useStoppedTurn` does with one agent: tells `setStopped` why each run that ends badly ended,
 * and null as the next one starts. That is its sentence, or the server's refusal kept whole when it
 * is OpenBot holding off, for `failureSaid` to draw calmly. Returns the function that stops watching.
 */
export function watchStoppedTurn(
  agent: Pick<AbstractAgent, "subscribe">,
  agentId: string,
  setStopped: (stopped: Failure | null) => void,
  noLongerUsable?: (botId: string) => Promise<boolean>,
): () => void {
  // Which run a sentence is about, so one that arrives after the next run began is dropped.
  let run = 0;
  // Whether this run began (RUN_STARTED heard): a failure after that is a turn cut off, not one unsent.
  let begun = false;
  // How far it got before it ended (`workAfter`), and so whether it may have started on the work.
  let work = NO_WORK;
  /*
   * Each failure keeps what is known of whether its run started (`RunFailure.mayHaveStarted`), so the
   * Bot page says it by the same rule a conversation does (`failedTurnWords`).
   */
  const subscription = agent.subscribe?.({
    onRunInitialized: () => {
      run += 1;
      begun = false;
      work = NO_WORK;
      setStopped(null);
    },
    onRunStartedEvent: ({ event }) => {
      begun = true;
      // A subagent's start is this run's work, never a run with nothing done (`workAfter`).
      work = workAfter(NO_WORK, event);
    },
    onEvent: ({ event }) => {
      work = workAfter(work, event);
    },
    onRunErrorEvent: ({ event }) => {
      const sentence = stoppedReason(event?.message);
      const code = runErrorCode(event);
      // Known to have done nothing only where the run's start was heard here.
      const started = mayHaveStarted(event, work)
        ? true
        : begun
          ? false
          : undefined;
      setStopped({
        message: sentence,
        ...(code ? { code } : {}),
        ...(started !== undefined ? { mayHaveStarted: started } : {}),
      } as RunFailure);
      recordFailedRun(sentence, event?.message);
    },
    onRunFailed: ({ error }) => {
      if (begun || !requestNotMade(error)) {
        const sentence =
          (begun ? laterRunFailure(error) : null) ?? stoppedReason(error);
        // Cut off after it began: nobody heard what it went on to do. Before: it never began.
        setStopped({ message: sentence, mayHaveStarted: begun } as RunFailure);
        recordFailedRun(sentence, error);
        return;
      }
      // Said once the server has answered whether the Bot is still theirs, or OpenBot is holding
      // off, so the wrong sentence is never drawn first.
      const failed = run;
      void failedRunReason(error, agentId, noLongerUsable).then((reason) => {
        // A hold is not a failure, and is not kept as one.
        if (!isHeld(reason)) recordFailedRun(reason.message, error);
        // The run request itself was not made: it did nothing. An Error keeps its class.
        if (failed === run)
          setStopped(
            reason instanceof Error
              ? reason
              : ({ ...reason, mayHaveStarted: false } as RunFailure),
          );
      });
    },
  });
  return () => {
    run += 1;
    subscription?.unsubscribe();
  };
}
