/** Refused for the size of what was sent, told as the message's or the conversation's. */
const SIZE = ["message_too_long", "too_long", "too_large"] as const;

/**
 * Whether a run ended for the very reason its AI connection can't run now.
 *
 * FOUND 30 DEC 2026. A run on a person's own AI server ended in the server's refusal, and right under
 * it the connection's card said almost the same again: the two sentences are written in two places, so
 * they were never word for word alike. Every reason a run can hit first was doubled the same way: a
 * wrong key, no credit, a missing model, a server that isn't there.
 *
 * READ FROM WHAT THE SERVER CALLS IT, NEVER FROM THE WORDS. A run's failure carries its kind
 * (`refusalKind`), whichever Bot ran it, and the connection its problem's code.
 */
const KINDS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["out-of-credit", new Set(["billing", "usage_limit", "usage_credits"])],
  ["key-refused", new Set(["key"])],
  ["no-key", new Set(["key"])],
  ["sign-in-ended", new Set(["key"])],
  [
    "model-not-found",
    // The last is from a server before it had the reason `refuses-runs`.
    new Set(["model", "model_unavailable", "provider_refuses_runs"]),
  ],
  ["refuses-runs", new Set(["provider_refuses_runs"])],
  ["limit-too-small", new Set(["window_too_small", ...SIZE])],
  [
    "unreachable",
    new Set([
      "unreachable",
      "provider_down",
      "no_response",
      "no_end",
      "connection_dropped",
      "model_silent",
    ]),
  ],
]);

export function refusalOf(problem: string, kind: string | undefined): boolean {
  return kind !== undefined && KINDS.get(problem)?.has(kind) === true;
}

/**
 * The kinds only OpenBot's own model gateway says, of the connection it sent the call to. A Bot
 * somebody connected may bring a model of its own, so its "wrong key" may be about a key of its own;
 * these two are about OpenBot's connection whichever Bot ran.
 */
export const SAID_BY_OPENBOT: ReadonlySet<string> = new Set([
  "provider_refuses_runs",
  "no_end",
]);

/**
 * Whether the connection's sentence is the true one of the two: on a connection too small for any Bot,
 * a run told as too long a message asks the person to shorten it, which can't help.
 */
export function connectionSaysItBetter(
  problem: string,
  kind: string | undefined,
): boolean {
  return (
    problem === "limit-too-small" && SIZE.some((refused) => refused === kind)
  );
}
