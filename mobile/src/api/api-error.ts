/**
 * A refusal from the server, with its status and the API's problem code when it gave one, whether a refusal of this
 * app as too old was for a security problem, and how long the server asked to be left alone (its Retry-After, in
 * milliseconds) when it said, and the sentence the server wrote for the person (`said`) when it wrote one: undefined
 * when the message is the app's own fallback.
 *
 * In a file of its own, importing nothing, so a rule that reads a refusal (../unsent.ts, ../setup.ts) loads without the
 * phone's sign-in and native modules, and the tests that hold it to the web app's run it as it is. ./request.ts throws
 * it and passes it on.
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly security = false,
    readonly retryAfterMs?: number,
    readonly said?: string,
    /**
     * Whether OpenBot itself answered: false for a server error only something in front of it
     * answered, with a page or a bare status (shared/unsent-words.ts `openBotAnswered`).
     */
    readonly fromOpenBot = true,
    /**
     * Whether OpenBot marked the refusal `retryable`: the same request sent again unchanged may pass, as the same
     * request's first try still running does (409 `IDEMPOTENCY_IN_PROGRESS`).
     */
    readonly retryable = false,
  ) {
    super(message);
    this.name = "ApiError";
  }
}
