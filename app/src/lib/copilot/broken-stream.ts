/**
 * A run whose live stream reached this browser out of shape, while the run itself went fine.
 *
 * WHAT HAPPENS. A run's events go from the runtime to Intelligence, which stores them and streams
 * them to the browser. The stream can reach the browser with an event out of place, so that a
 * message or a call's pieces arrive without the start they belong to, or a start arrives twice.
 *
 * - Seen on Windows in 1.0.2-rc.1, from an older gateway: a Bot already streaming when the browser
 *   joined its run got what was stored so far as one block, and later pieces below the block's
 *   highest number were dropped as already sent. The reply drew as "ows httpbin's JSON echo of the
 *   second other fields are empty." while the stored message was whole. The gateway now keeps each
 *   message's and call's start, pieces and end in order in that block.
 * - Seen on a 1.5 candidate in WebKit (the error only; the screen was right): a run's stream whose
 *   socket failed several times in a row joined the thread again from the place the whole thread
 *   had reached. That place is shared by every connection the SDK has open on the thread, and
 *   another one had already moved it past a call's start, so the run's stream got that call's
 *   pieces without it. The fix, resuming from the run stream's own place, is in CopilotKit's SDK.
 *
 * WHAT THE BROWSER MAKES OF IT. AG-UI's checks refuse the event out of place ("Cannot send
 * 'TOOL_CALL_ARGS' event: No active tool call found with ID ...", or "Cannot send
 * 'TEXT_MESSAGE_START' event: A text message with ID ... is already in progress"). The run fails in
 * the browser: its reply keeps the pieces that arrived, the snapshot at its end that would have put
 * it right never applies, and the browser steps it asked for are never taken. In the run after a
 * turn's first, nothing said so.
 *
 * WHAT IS DONE ABOUT IT HERE. The stored thread is whole, so the turn reads the run back from it
 * (`mergeStoredMessages`), and carries on once if the run's browser steps were never taken.
 */

/** AG-UI's own wording when a stream breaks its rules (`verifyEvents` in `@ag-ui/client`). */
const OUT_OF_SHAPE = /^Cannot send '[A-Z_]+' event\b/;

/** Whether a run failed in this browser because its stream arrived out of shape. */
export function isBrokenStream(error: unknown): boolean {
  const said =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  return OUT_OF_SHAPE.test(said.trim());
}

/** Said when the turn could not be read back or carried on: never silence. */
export const STREAM_BROKE =
  "Part of this answer didn't come through. Open the conversation again, or ask the Bot to carry on.";
