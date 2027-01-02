import { openBotAnswered } from "@openbot/shared/unsent-words";
import { ClientError, NoAnswerError } from "@/lib/client";
import { reportAppError } from "@/lib/error-reporting";
import { isHeld } from "@/lib/load-failure";

/**
 * A SEND THAT NEVER LEFT THIS BROWSER, RECORDED BY NAME.
 *
 * A message the server never received leaves no trace on the server: nothing to count, and nothing
 * to say which rule turned it away. SEEN IN REAL USE: a subthread's first message said "Something
 * went wrong, so your message wasn't sent" with no model call, no run and no server line at all, and
 * the browser's console, the only place that said why, was gone before anyone looked.
 *
 * So each way the chat says a message wasn't sent without its request reaching OpenBot is recorded
 * here, by name, through the app's own error report (`message_not_sent`, `error-reporting.tsx`),
 * which OpenBot counts with the rest of its product telemetry. Never the message's words: only the
 * reason, and the runtime client's own error code where it said one just before.
 *
 * What the person reads is the shared rule's (shared/unsent-words.ts): the general sentence for a
 * fault, as ChatGPT ("Something went wrong") and Claude say one, and a named sentence wherever the
 * person can act on it. The reason is for whoever counts and fixes it.
 */
export type NeverLeft =
  /** The conversation never finished joining its thread in time, so the run was never asked for. */
  | "join_timeout"
  /** The runtime client turned the run down before it left this browser (no run was initialized). */
  | "run_never_started"
  /** An earlier page held the message and went before it was sent; the server shows it never had it. */
  | "earlier_page_lost"
  /** A step of the send threw in this browser before any request of it was answered (its class named). */
  | "threw_before_sending"
  /** A request of the send had no answer from OpenBot: nothing answered, or only a gateway in front. */
  | "unreached"
  /** Drawn as sent, and still not heard starting on the server a while on: the step it stood at named. */
  | "stalled";

/**
 * Where a send stands, from the press to the server starting its run, for a send that stalls
 * (`watchSendStall`): waiting for the runtime's agent, waiting for the conversation's join, reading
 * what the run carries (call history, stored answers), the run asked of the runtime client, the run
 * being built in this browser (its Bot's offer read, its parts), or its request gone with nothing
 * heard back.
 */
export type SendStep =
  | "waiting_runtime"
  | "waiting_join"
  | "reading_history"
  | "run_requested"
  | "run_building"
  | "run_sent";

/** By thread, the send going there now, for the run request to say it has gone (`runLeaving`). */
const watched = new Map<string, { at: (step: SendStep) => void }>();

/**
 * A run request for `threadId` is going to the network now (lib/copilot/run-parts.ts): the send in
 * that thread, if one is watched, stands at `run_sent`. Before this, the run was still being built.
 */
export function runLeaving(threadId: string): void {
  watched.get(threadId)?.at("run_sent");
}

/**
 * How long a send may go without its run starting on the server before it is recorded as stalled:
 * half the join's own bound (`SEND_WAITS_FOR_JOIN_MS`), so a send stuck anywhere is recorded before
 * that bound or a person's reload ends it. An object, so a test can shorten it.
 */
export const sendStallPeriod = { ms: 10_000 };

/**
 * A SEND THAT HANGS BEFORE ITS RUN STARTS IS RECORDED WHILE IT HANGS, BY THE STEP IT STANDS AT.
 *
 * SEEN IN REAL USE: a subthread's message was drawn as sent, its run request never left,
 * and nothing failed: the page waited until the person reloaded, and the next page could only say the
 * message had been lost, not where the first one stood. So each send is watched from the press: if
 * the server has not started its run `ms` on, one record is sent with the step (`SendStep`), once,
 * while the page is still there. `at` moves the step; `over` ends the watch (the run started, or the
 * send ended either way, said and recorded by its own reason). `threadId`: the conversation's thread,
 * whose run request says when it has gone (`runLeaving`).
 */
export function watchSendStall(
  threadId: string,
  ms = sendStallPeriod.ms,
): {
  at: (step: SendStep) => void;
  over: () => void;
} {
  let step: SendStep = "waiting_runtime";
  let done = false;
  const watch = {
    at: (next: SendStep) => {
      if (!done) step = next;
    },
    over: () => {
      done = true;
      clearTimeout(timer);
      if (watched.get(threadId) === watch) watched.delete(threadId);
    },
  };
  const timer = setTimeout(() => {
    if (done) return;
    done = true;
    if (watched.get(threadId) === watch) watched.delete(threadId);
    recordNeverLeft("stalled", step);
  }, ms);
  watched.set(threadId, watch);
  return watch;
}

/** How recent the runtime client's own error must be to be this send's cause. */
const CAUSE_WITHIN_MS = 5_000;

let lastRuntimeError: { code: string; at: number } | null = null;

/** A fixed name (an error code or class), never free text that could carry what somebody wrote. */
const NAME = /^[A-Za-z0-9_.:-]{1,64}$/;

/**
 * The runtime client (CopilotKit) reported an error: kept a moment, so a send it turned down is
 * recorded with the client's own code, and the error's class name, beside its reason. Both are fixed
 * names; the error's message is never kept. The client turns down a run before it leaves (anything
 * thrown while it builds the run, such as a tool whose schema it can't write) by reporting it as
 * AGENT_RUN_FAILED and answering as if the run had gone (`runAgent` in @copilotkit/core).
 */
export function noteRuntimeError(code: string, errorName?: string): void {
  if (!NAME.test(code)) return;
  const name = errorName && NAME.test(errorName) ? errorName : null;
  lastRuntimeError = {
    code: name && name !== "Error" ? `${code}/${name}` : code,
    at: Date.now(),
  };
}

/** The record's message for a reason: the reason, and the runtime's code when it said one just now. */
export function neverLeftSaid(reason: NeverLeft, now = Date.now()): string {
  const cause =
    reason === "run_never_started" &&
    lastRuntimeError &&
    now - lastRuntimeError.at <= CAUSE_WITHIN_MS
      ? lastRuntimeError.code
      : null;
  return cause ? `${reason}: ${cause}` : reason;
}

/** Record a send that never left this browser. Never throws, never waits. */
export function recordNeverLeft(reason: NeverLeft, cause?: string): void {
  const said = neverLeftSaid(reason);
  const record = new Error(
    cause && NAME.test(cause) ? `${said}: ${cause}` : said,
  );
  record.name = "MessageNotSent";
  reportAppError("message_not_sent", record);
}

/**
 * EVERY STEP OF EVERY SEND, BY THE SAME RULE. A send's failure the chat says (`sayUnsaid`) is recorded
 * here when OpenBot never answered it: it threw in this browser (a `NotSentError` from a renewal that
 * couldn't tell whose the session is, a client error building the request, anything), or nothing
 * answered its request. A refusal OpenBot answered is not: the server writes its own line for it
 * (`run-request-refused`), and a hold (too many requests, a 503 with a wait) is a status, not a fault.
 *
 * A `NotSentError` is recorded too, but the record is itself a request, held by the same rule while
 * whose the session is can't be told (lib/page-person.ts), so it goes only once the page can send.
 */
export function recordUnsentError(error: unknown): void {
  const unsent = unsentReason(error);
  if (unsent) recordNeverLeft(unsent.reason, unsent.cause);
}

/** Which reason a failed send is recorded under, or null where OpenBot answered it or held it. */
export function unsentReason(
  error: unknown,
): { reason: NeverLeft; cause?: string } | null {
  if (isHeld(error)) return null;
  if (error instanceof NoAnswerError) return { reason: "unreached" };
  if (error instanceof ClientError)
    return openBotAnswered(error.status, error.body ?? null)
      ? null
      : { reason: "unreached", cause: `HTTP_${error.status}` };
  const name =
    typeof error === "object" && error !== null && "name" in error
      ? String((error as { name: unknown }).name)
      : typeof error;
  return { reason: "threw_before_sending", cause: name };
}
