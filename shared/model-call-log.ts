/**
 * ONE LOG LINE FOR A MODEL CALL THAT FAILED OR WAS REFUSED, IN THE GATEWAY AND EVERY ENGINE.
 *
 * FOUND ON STAGING, 12 DEC 2026 (PX-51): a ChatGPT plan refused a call, and all anyone could read
 * afterwards was the message text inside an SDK's "Error code: 400 - ..." string. No error type, no
 * code, no request id to quote to the provider, and nothing that said whether the refusal came as
 * the answer's HTTP status or as an error event inside a stream that had already begun.
 *
 * So every place that sees a model call fail writes the same fields: where the failure was read
 * (`at`: the answer's status, an event inside its stream, or no answer at all), the provider's
 * status, its own error type and code, its message, the request id it gave the call, and the
 * refusal category where the provider's refusal shapes say it declined (`model-call-policy.ts`).
 * `shared/model_call_log.py` is its Python twin.
 */

export const MODEL_CALL_FAILED = "model-call-failed";

export type ModelCallFailure = {
  /** Where the failure was read: the answer's HTTP status, an error event in its stream, or none. */
  readonly at: "status" | "stream" | "no_answer";
  readonly status?: number;
  /** The provider's own error type (`invalid_request_error`, `overloaded_error`, ...). */
  readonly errorType?: string;
  /** The provider's own error code (`invalid_prompt`, `context_length_exceeded`, ...). */
  readonly errorCode?: string;
  readonly message?: string;
  /** The id the provider gave the call (`x-request-id`, `request-id`, or its error's own). */
  readonly requestId?: string;
  /** The refusal's category, where the provider declined (`refusalInError`). */
  readonly refusal?: string;
  /** Which try at the call this was (1 is the first), where it was sent again after a refusal. */
  readonly attempt?: number;
  /** How many reasoning items carried from earlier steps the request sent, for the provider's support. */
  readonly reasoningItems?: number;
  /** How many of those repeat one sent before in the same request (`carriedReasoning`). */
  readonly duplicateReasoningItems?: number;
  readonly route?: string;
  readonly provider?: string;
  readonly run?: string;
};

/** The longest message a line keeps: enough to read, never a whole prompt echoed back. */
const MESSAGE_CHARS = 500;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * The provider's own error type, code and message from an error's body, in each provider's shape:
 * OpenAI's and Anthropic's `{error: {type, code, message}}`, Gemini's `[{error: {status, code,
 * message}}]`, a stream's `{type: "error", error | code, message}` and the Responses API's
 * `{type: "response.failed", response: {error}}`. Undefined fields where it says nothing.
 */
export function errorFieldsOf(
  body: unknown,
): Pick<ModelCallFailure, "errorType" | "errorCode" | "message"> {
  let value = body;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return text(value)
        ? { message: (value as string).slice(0, MESSAGE_CHARS) }
        : {};
    }
  }
  if (Array.isArray(value)) value = value[0];
  if (!isObject(value)) return {};
  const response = isObject(value.response) ? value.response : undefined;
  const error = isObject(value.error)
    ? value.error
    : response && isObject(response.error)
      ? response.error
      : value;
  const errorType =
    text(error.type) ??
    text(error.status) ??
    (value !== error && value.type !== "error" ? text(value.type) : undefined);
  const errorCode = text(error.code);
  const message = text(error.message) ?? text(value.message);
  return {
    ...(errorType ? { errorType } : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(message ? { message: message.slice(0, MESSAGE_CHARS) } : {}),
  };
}

/** The request id a provider's answer names, by the headers the providers send it in. */
export function requestIdOf(
  headers: { get(name: string): string | null } | undefined,
): string | undefined {
  if (!headers) return undefined;
  for (const name of ["x-request-id", "request-id", "x-amzn-requestid"]) {
    const value = headers.get(name)?.trim();
    if (value) return value.slice(0, 200);
  }
  return undefined;
}

/** The line, as JSON: the fields that were said, the message held to its length. */
export function modelCallFailureLine(failure: ModelCallFailure): string {
  const out: Record<string, unknown> = { type: MODEL_CALL_FAILED };
  for (const [name, value] of Object.entries(failure))
    if (value !== undefined && value !== "")
      out[name] =
        name === "message" && typeof value === "string"
          ? value.slice(0, MESSAGE_CHARS)
          : value;
  return JSON.stringify(out);
}
