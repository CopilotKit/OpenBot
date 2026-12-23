/**
 * A model call that fails for a passing reason is asked again, by itself, and the turn carries on.
 *
 * FOUND ON OPENBOT CLOUD, 2026-12-04. A Bot on a ChatGPT plan was 17 steps into a turn, and had just
 * said it would do more, when the model call for step 18 broke: chatgpt.com answered 200, and 0.6 s
 * later reset the connection. The model gateway's answer broke with it, this engine's fetch read
 * undici's `TypeError: terminated` (read ECONNRESET), and the run ended with a RUN_ERROR. Nothing
 * retried an answer that broke once it had begun.
 *
 * THE POLICY IS OPENBOT'S ONE, in `shared/model-retry.ts` (and its JSON), which the built-in Bot on
 * the server, the model gateway and the LangGraph Python engine read too: Claude Code's ten tries
 * for every passing failure, rate limits included, from 500 ms to 32 s apart; a stalled stream or a
 * request that never got its headers once; the wait a provider asks for kept to, up to a minute
 * while somebody watches and five where nobody does (`forwardedProps.openbotUnattended`); and never
 * a quota, a spend limit or a key, which need the person. What that file says, and why, is there.
 *
 * What this engine adds is how a step is asked again:
 *  - Anthropic's own recovery for a stream interrupted part way: keep what was received, and ask again
 *    with a user message that says the response was interrupted and to continue from where it left off
 *    (platform.claude.com/docs/en/build-with-claude/streaming, "Error recovery"). The step's words so
 *    far stay on the person's screen and are carried on under the same message (`CONTINUE`).
 *    Thinking and a call's half-written arguments cannot be carried on; the step is asked again for
 *    those, and a run whose try broke mid-call ends with a MESSAGES_SNAPSHOT that holds only the
 *    calls the step finally made (run.ts, `brokeMidCall`).
 *  - No call is ever run twice. A call is closed for the caller to run as soon as it is written
 *    (run.ts `streamStep`), so an answer that broke after it finished a call is never asked again:
 *    the step ends with its words and the calls it finished, the half-written one left out, and the
 *    turn goes on from their results, as Claude Code's does (run.ts `endsAtFinishedCalls`). One that
 *    broke before it finished any call is asked again here, mid-answer included.
 *
 * ONE OWNER OF RETRIES: THIS ENGINE, for every model call it makes, before its answer begins and part
 * way through it. The model client's own (LangChain's, the vendor SDK's) are off (`models.ts`). Every
 * call says so to OpenBot's model gateway (`x-openbot-retries: own`), which then passes every answer
 * through as it came, and never asks a provider again once a byte of an answer went on, for any caller
 * (server model-gateway/retry.ts). The server's carry-on, which runs a whole turn again, reads the
 * tries made from `retryCount` on the run's RUN_ERROR (retry-details.ts) and never stacks its own on
 * them while a person watches. A run the server retries itself (`openbotSendOnce`) is asked once.
 *
 * WHAT THE PERSON SEES: while a step waits to be asked again, the run sends AG-UI's own CUSTOM event
 * `openbot.reconnecting` (`{ attempt, attempts, retryInMs }`), and `openbot.reconnected` once the
 * answer is coming again. Plain AG-UI, so any Bot can send it and the app draws it the same for all:
 * "Retrying in Ns · attempt x/y". Only when the tries are used up does the run end with its
 * RUN_ERROR, as before.
 */
export {
  askedWaitMs,
  CONTINUE,
  type FailureKind,
  type Passing,
  passingFailure,
  pause,
  RECONNECTED,
  RECONNECTING,
  RETRIES,
  RETRY_POLICY,
  Retries,
  type RetryTiming,
  type RunMode,
  triesFor,
  useRetryTiming,
} from "../../shared/model-retry.ts";
