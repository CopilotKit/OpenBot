/**
 * The problems of an AI connection that Check again asks the provider about (checkAiConnection): the
 * ones its own answers, or its silence, marked, which the next call that works clears. The card in a
 * conversation and the connection's page in Settings both offer the button by this list, so the
 * server's "then check again" always has one to press.
 */
export const CHECKED_AGAIN: ReadonlySet<string> = new Set([
  "out-of-credit",
  "key-refused",
  "model-not-found",
  "refuses-runs",
  "limit-too-small",
  "unreachable",
]);
