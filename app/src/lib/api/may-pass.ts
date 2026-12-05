import { ClientError } from "@/lib/client";

/**
 * Whether a failed request may succeed if it is sent again unchanged, as Google's and AWS's
 * guidance for retrying uploads has it: no answer at all, a timeout (408), too many requests (429),
 * any server error (5xx, Cloudflare's 520 to 524 among them), or a refusal OpenBot itself marks
 * `retryable` (the same request's first try still running, 409 `IDEMPOTENCY_IN_PROGRESS`). Never
 * any other refusal.
 */
export function mayPass(error: unknown): boolean {
  // No answer at all: the connection dropped, or the browser gave up (`NoAnswerError`).
  if (error instanceof TypeError) return true;
  if (!(error instanceof ClientError)) return false;
  return (
    error.status === 408 ||
    error.status === 429 ||
    (error.status >= 500 && error.status <= 599) ||
    error.body?.retryable === true
  );
}
