/**
 * How a failed run ends: one RUN_ERROR carrying the provider's own words, a code the server reads,
 * and `metadata.errorCategory`.
 *
 * The same codes and sentences as agent-langgraph-agui (`tool_runtime.py`), so the server's refusal
 * reading (`provider-refusal.ts`) and `refusal_kind` treat this engine as it treats that one. The
 * category is the one agent-claude-sdk sends, in Claude Code's spelling (`AssistantMessageError`),
 * which is what `BY_CATEGORY` on the server reads: `authentication_failed`, not `authentication`.
 *
 * LangChain JS throws each vendor SDK's own error, not the AI SDK's `APICallError`: the OpenAI and
 * Anthropic SDKs' `APIError` (`status`, `error` = the body, `message` = "400 ..."), and
 * `@langchain/google`'s `RequestError` / `AuthError` (`statusCode`, `message` = Google's words).
 * Each is read here by what it carries rather than by class, so a wrapped one reads the same.
 */

import { MODEL_WINDOW_TOO_SMALL as MODEL_WINDOW_TOO_SMALL_CODE } from "../../shared/context-overflow.ts";
import {
  errorFieldsOf,
  type ModelCallFailure,
  requestIdOf,
} from "../../shared/model-call-log.ts";
import { refusalInError } from "../../shared/model-call-policy.ts";
import {
  isSetupProblem,
  isUnreachedStatus,
  quotaOf,
} from "../../shared/model-retry.ts";
import { OutputLimitError } from "../../shared/output-limit.ts";

export const MODEL_REFUSED = "OPENBOT_MODEL_REFUSED";
export const MODEL_AUTH_REQUIRED = "OPENBOT_MODEL_AUTH_REQUIRED";
export const MODEL_BILLING = "OPENBOT_MODEL_BILLING";
export const MODEL_UNREACHABLE = "OPENBOT_MODEL_UNREACHABLE";
/** The request was still too long after every way of making room: the latest message is. */
export const MODEL_MESSAGE_TOO_LONG = "OPENBOT_MODEL_MESSAGE_TOO_LONG";

/**
 * The request can't fit the model however much room is made: what every request carries is past the
 * limit the provider named (shared/context-overflow.ts). Carries the provider's own words, numbers
 * and all; the server says the rest.
 */
export const MODEL_WINDOW_TOO_SMALL = MODEL_WINDOW_TOO_SMALL_CODE;

/** What a person reads when a run fails for a reason that is not the provider's. */
export const RUN_FAILED =
  "The Bot stopped before it finished answering. Try again.";

export type ErrorCategory =
  | "rate_limit"
  | "billing_error"
  | "server_error"
  | "invalid_request"
  | "authentication_failed"
  | "model_not_found"
  | "outdated_client"
  | "refusal"
  | "unknown";

export type RunFailure = {
  message: string;
  code?: string;
  category?: ErrorCategory;
  /** More for the RUN_ERROR's `metadata`, beside `errorCategory`: a refusal's category and words. */
  metadata?: Record<string, string>;
};

/**
 * What a provider said about why its model declined, as far as it said anything: the policy area
 * (Anthropic's `stop_details.category`: `cyber`, `bio`, `reasoning_extraction`…; `content_filter`
 * for OpenAI's filter, `safety` for Gemini's), its own sentence (`stop_details.explanation`, which
 * Anthropic says to show and never parse), and the model that declined. Each may be missing:
 * Anthropic sends `category: null` for a refusal outside its named areas.
 * https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback#refusal-response
 */
export type DeclinedDetails = {
  category?: string;
  explanation?: string;
  model?: string;
};

/**
 * The model declined to answer: Anthropic's `stop_reason: "refusal"`, OpenAI's content filter or
 * `refusal` content, Gemini's safety stop, or OpenBot's model gateway saying one of them
 * (`declinedByGateway`). The one real refusal, sent as category "refusal" so the server says so,
 * with what the provider said about it (`details`) so the server can say why and choose the model
 * Anthropic recommends for trying again.
 */
export class ModelDeclinedError extends Error {
  readonly details: DeclinedDetails;
  constructor(
    words: string,
    details: DeclinedDetails = {},
    options?: { cause?: unknown },
  ) {
    super(words || "The model declined to answer this request.", options);
    this.name = "ModelDeclinedError";
    this.details = cleanDetails(details);
  }
}

/** A category as a closed word, an explanation cut to a sentence's length, a model's name. */
function cleanDetails(details: DeclinedDetails): DeclinedDetails {
  const category = details.category?.trim().toLowerCase();
  const explanation = details.explanation?.trim().slice(0, 500);
  const model = details.model?.trim();
  return {
    ...(category && /^[a-z0-9_]{1,40}$/.test(category) ? { category } : {}),
    ...(explanation ? { explanation } : {}),
    ...(model && /^[\w.:/@-]{1,120}$/.test(model) ? { model } : {}),
  };
}

/**
 * OpenBot's model gateway saying a model declined: it ends an
 * answer whose provider stopped with a classifier refusal in the wire's own error, so a Bot that
 * knows nothing of refusals still fails its run and is told why. Its words carry this marker:
 * "Claude declined to answer this request. [openbot_model_declined category=cyber model=claude-opus-5-5]
 * This request was declined because it could enable cyber harm." A category or model it couldn't
 * name is `none` or `unknown`.
 */
export const DECLINED_MARKER =
  /\[openbot_model_declined category=([a-z0-9_]+) model=([^\]\s]+)\]\s*([\s\S]*)$/;

/** The gateway's refusal in an error's words, as a ModelDeclinedError, or undefined. */
export function declinedByGateway(
  error: unknown,
): ModelDeclinedError | undefined {
  if (error instanceof ModelDeclinedError) return error;
  for (const link of links(error)) {
    for (const said of [providerWords(link), text(link.message)]) {
      if (!said) continue;
      const found = DECLINED_MARKER.exec(said);
      if (!found) continue;
      const [, category, model, explanation] = found;
      const before = said.slice(0, found.index).trim();
      return new ModelDeclinedError(
        before || "The model declined to answer this request.",
        {
          ...(category && category !== "none" ? { category } : {}),
          ...(model && model !== "unknown" ? { model } : {}),
          ...(explanation?.trim() ? { explanation: explanation.trim() } : {}),
        },
        { cause: error },
      );
    }
  }
  return undefined;
}

/** A refusal's details as the RUN_ERROR's metadata names them (the server reads these). */
export function declinedMetadata(
  details: DeclinedDetails,
): Record<string, string> {
  return {
    ...(details.category ? { refusalCategory: details.category } : {}),
    ...(details.explanation ? { refusalExplanation: details.explanation } : {}),
    ...(details.model ? { refusalModel: details.model } : {}),
  };
}

/**
 * The provider refused the request as too long even with every earlier result cleared and every
 * earlier message cut (`context-room.ts`), so what is left is the latest message itself. Carries the
 * provider's own words; the server says the rest.
 */
export class MessageTooLongError extends Error {
  constructor(words: string) {
    super(words || "The request is too long for the model.");
    this.name = "MessageTooLongError";
  }
}

/**
 * The provider refused the request as too big, and what every request carries (the instructions and
 * the tools, or an account's per-minute cap below any request) is already past its limit, so no room
 * made in the conversation can fit it. Ended at once rather than cleared harder three times, as
 * Claude Code says "compacting cannot make it fit" instead of compacting. Carries the provider's own
 * words.
 */
export class WindowTooSmallError extends Error {
  constructor(words: string) {
    super(words || "The request is too large for the model.");
    this.name = "WindowTooSmallError";
  }
}

/**
 * A RUN_ERROR from the ChatGPT plan's harness, relayed as that harness said it: its words, its code
 * and its category are already the contract's.
 */
export class HarnessRunError extends Error {
  readonly code?: string;
  readonly category?: string;
  constructor(message: string, code?: string, category?: string) {
    super(message);
    this.name = "HarnessRunError";
    this.code = code;
    this.category = category;
  }
}

/**
 * What the providers say when the money has run out, in any of their spellings. The same pattern as
 * agent-langgraph-agui's `BILLING` and the server's `model-billing.ts`.
 */
export const BILLING =
  /(no credits remaining|credit[_ ]balance|insufficient[_ ]quota|used all available credits|spending limit|exceeded your current quota|usage limits?|purchase (more )?credits)/i;

/** Claude's "version 2.1.290 or newer is required": only a newer client fixes it. */
const OUTDATED =
  /does not support this model;? version [\d.]+ or newer is required|\bor newer is required\b/i;

/**
 * A key the provider would not take, in the words of providers that answer it with a 400: Gemini's
 * "API key not valid. Please pass a valid API key." (INVALID_ARGUMENT, reason API_KEY_INVALID).
 */
const KEY =
  /api key not valid|api_key_invalid|incorrect api key|invalid x-api-key|invalid api key/i;

/** The codes a connection that never opened is given, by Node, undici and the SDKs. */
const NOT_CONNECTED = new Set([
  "ECONNREFUSED",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
]);

/**
 * A connection that broke after the model's answer began, by the codes and words Node's and
 * undici's fetch give it: undici's "terminated" around a socket's `ECONNRESET`, "other side closed"
 * (`UND_ERR_SOCKET`), Node's "socket hang up". The same as the server's `BROKEN_SOCKET`.
 */
const CUT_CODES = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"]);
const CUT_WORDS =
  /^terminated$|other side closed|socket hang up|socket connection was closed unexpectedly/i;

type Link = Record<string, unknown> & { message?: unknown; name?: unknown };

/** The error and every error it was raised from. */
export function links(error: unknown): Link[] {
  const seen = new Set<unknown>();
  const out: Link[] = [];
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    out.push(current as Link);
    current = (current as { cause?: unknown }).cause;
  }
  return out;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** The HTTP status a provider answered with, as each SDK keeps it. */
export function statusOf(link: Link): number | undefined {
  for (const value of [
    link.status,
    link.statusCode,
    asRecord(link.response)?.status,
  ]) {
    if (typeof value === "number" && value >= 400 && value <= 599) return value;
  }
  return undefined;
}

/**
 * The status each provider answers a kind of error with, by the kind its error body names, read in
 * order (a key named "invalid" is still a key): Anthropic's `type` (`overloaded_error` is its 529),
 * OpenAI's `type` and `code`, Google's `status`. The same table as the server's `model-billing.ts`.
 */
const STATUS_OF_KIND: readonly [RegExp, number][] = [
  [/billing_error|payment_required/, 402],
  [/authentication|invalid_api_key|api_key_invalid|unauthenticated/, 401],
  [/permission/, 403],
  [/not_found/, 404],
  [/request_too_large|payload_too_large/, 413],
  [/rate_limit|insufficient_quota|resource_exhausted|too_many_requests/, 429],
  [/overloaded/, 529],
  [/unavailable/, 503],
  [/timeout|deadline_exceeded/, 504],
  [/server_error|api_error|internal/, 500],
  [/invalid|bad_request|context_length|failed_precondition/, 400],
];

/**
 * The status of a provider's error sent part way through a stream that began with a 200.
 *
 * Anthropic's SDK throws its `event: error` as an `APIError` with no status and the frame as its
 * body (`{"type":"error","error":{"type":"overloaded_error",…}}`), and OpenAI's throws
 * `data: {"error":{…}}` the same way. Only an error carrying a provider's body is read, and only by
 * a kind the providers name: a socket's own `code` is not one.
 */
function streamedStatus(link: Link): number | undefined {
  const body = bodyOf(link);
  if (!body || typeof body !== "object") return undefined;
  const nested = asRecord(body.error);
  for (const value of [nested?.code, body.code])
    if (typeof value === "number" && value >= 400 && value <= 599) return value;
  const kind = [
    body.type,
    body.code,
    body.status,
    nested?.type,
    nested?.code,
    nested?.status,
  ]
    .filter(
      (value): value is string =>
        typeof value === "string" && value !== "error",
    )
    .join(" ")
    .toLowerCase();
  if (!kind) return undefined;
  return STATUS_OF_KIND.find(([pattern]) => pattern.test(kind))?.[1];
}

/** The provider's error body, as each SDK keeps it. */
function bodyOf(link: Link): Record<string, unknown> | string | undefined {
  // OpenAI's SDK keeps only the body's `error` field; Anthropic's keeps the whole body.
  if (typeof link.error === "string") return link.error;
  return (
    asRecord(link.error) ?? asRecord(link.body) ?? asRecord(link.responseBody)
  );
}

/** The provider's own message, without the SDK's status prefix. */
export function providerWords(link: Link): string {
  const body = bodyOf(link);
  if (typeof body === "string") {
    if (body.trim()) return body.trim();
  } else if (body) {
    const nested = body.error;
    for (const value of [
      asRecord(nested)?.message,
      typeof nested === "string" ? nested : undefined,
      body.message,
      body.detail,
    ]) {
      const found = text(value);
      if (found) return found;
    }
  }
  const message = text(link.message) ?? "";
  return (
    message.replace(/^\d{3}\s+(?:status code \(no body\))?/, "").trim() ||
    message
  );
}

/** The provider's machine-readable kind of error, where its body has one. */
function providerKind(link: Link): string {
  const body = bodyOf(link);
  const record = typeof body === "object" ? body : undefined;
  const nested = asRecord(record?.error);
  return [
    record?.type,
    record?.code,
    record?.status,
    nested?.type,
    nested?.code,
    nested?.status,
    link.type,
    link.code,
  ]
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .toLowerCase();
}

/** Which category a provider's refusal is, by its status, its kind and its words. */
export function categoryFor(
  status: number | undefined,
  kind: string,
  words: string,
): ErrorCategory {
  /*
   * A 429 is out of credit only when OpenBot's one reading of provider answers says so
   * (`shared/model-retry.ts`): Gemini says "check your plan and billing details" for a per-minute
   * limit too, which is a throttle, and a daily quota is a limit that resets, not credit.
   */
  const limited = status === 429 || /rate_limit|resource_exhausted/.test(kind);
  if (
    limited
      ? quotaOf(words, kind) === "spend"
      : BILLING.test(words) ||
        /insufficient_quota|billing_error|credit/.test(kind) ||
        // By its words whatever its status: a ChatGPT plan's usage limit comes as a 500.
        quotaOf(words, kind) === "spend"
  )
    return "billing_error";
  if (OUTDATED.test(words)) return "outdated_client";
  if (status === 402) return "billing_error";
  if (
    status === 401 ||
    /authentication_error|unauthenticated|invalid_api_key|api_key_invalid/.test(
      kind,
    ) ||
    KEY.test(words)
  )
    return "authentication_failed";
  if (status === 403 || /permission_error|permission_denied/.test(kind))
    return "authentication_failed";
  /*
   * A provider not set up to serve this model for this account, whatever status it said it with
   * (OpenBot Cloud, 2026-12-15: a router's 503 "No provider key is set up for any provider that has
   * this model"): the account can't use this model until somebody sets it up, so it reads as one, and
   * the server shows the provider's own words. Never "the provider is overloaded".
   */
  if (isSetupProblem(words, kind)) return "model_not_found";
  if (status === 429 || /rate_limit|resource_exhausted/.test(kind))
    return "rate_limit";
  if (
    /model_not_found/.test(kind) ||
    (status === 404 && /\bmodel\b/i.test(words))
  )
    return "model_not_found";
  if (
    (status !== undefined && status >= 500) ||
    /overloaded|api_error|unavailable|internal/.test(kind)
  )
    return "server_error";
  if (status !== undefined && status >= 400) return "invalid_request";
  return "unknown";
}

/** Whether nothing answered at the model's address: the request never reached a provider. */
export function unreached(error: unknown): boolean {
  return links(error).some((link) => {
    // The OpenAI and Anthropic SDKs' classes keep the name "Error"; their constructors say which.
    const kind = `${String(link.name)} ${(link as { constructor?: { name?: string } }).constructor?.name ?? ""}`;
    return (
      /\bAPIConnection(?:Timeout)?Error\b/.test(kind) ||
      (typeof link.code === "string" && NOT_CONNECTED.has(link.code))
    );
  });
}

/**
 * The code of a connection to the model that broke part way through its answer, or undefined.
 *
 * FOUND ON OPENBOT CLOUD, 2026-12-03. A Bot on GPT-6.1 Terra had said a line and was writing a
 * Google Slides deck into a call's arguments when OpenAI's stream broke 44 seconds in. The model
 * gateway's answer broke with it, and this engine's fetch threw undici's `TypeError: terminated`,
 * caused by `read ECONNRESET`. That has no status and is not a connection that never opened, so the
 * run ended with `RUN_FAILED`, and the person read "The Bot stopped before it finished answering"
 * with no way on.
 *
 * Inside a run the only connection is the model's: OpenBot's tools go back to the caller as
 * pending calls, and the one tool answered here (recall) reads memory. A stop the caller asked for
 * aborts, and is the caller's, not the connection's.
 */
export function droppedConnection(error: unknown): string | undefined {
  const chain = links(error);
  if (chain.some((link) => link.name === "AbortError")) return undefined;
  for (const link of chain)
    if (typeof link.code === "string" && CUT_CODES.has(link.code))
      return link.code;
  for (const link of chain)
    if (typeof link.message === "string" && CUT_WORDS.test(link.message.trim()))
      return link.message.trim();
  return undefined;
}

/**
 * The words a dropped connection ends the run with. The server reads "Connection dropped" as one
 * (`connection_dropped` in provider-refusal.ts), as it reads Claude Code's "API Error: Connection
 * dropped (ECONNRESET)", and tells the person the connection to their model dropped, with Carry
 * on: the turn may already have done work, so it is carried on rather than sent again.
 */
export function droppedMessage(code: string, provider: string): string {
  const who =
    provider === "Your model provider" ? "your model provider" : provider;
  return `Connection dropped (${code}) before ${who} finished answering.`;
}

/**
 * Where the model was dialled, as host and port only: a base URL can carry a user and password,
 * and some gateways put a key in the path. Nothing for OpenBot's own sign-in proxy, whose address
 * is OpenBot's and not the model's.
 */
export function shownAddress(baseUrl: string | undefined): string | undefined {
  if (!baseUrl) return undefined;
  try {
    const url = new URL(baseUrl);
    if (url.pathname.includes("/api/model-provider/")) return undefined;
    return url.host || undefined;
  } catch {
    return undefined;
  }
}

export function unreachableMessage(address: string | undefined): string {
  const at = address ? ` at ${address}` : "";
  return `OpenBot couldn't reach the AI model${at}. Check that it's running and the address is right.`;
}

/** A link's provider body as JSON text, for the provider table's readers. */
function bodyText(link: Link): string {
  const body = bodyOf(link);
  if (typeof body === "string") return body;
  return body ? JSON.stringify(body) : "";
}

/**
 * The provider's refusal in an error, by the provider table's shapes (`refusalInError`): its
 * category, and the provider's own words. Undefined when the error is not one.
 */
export function refusalOf(
  error: unknown,
): { category?: string; words: string } | undefined {
  for (const link of links(error)) {
    const status = statusOf(link);
    const words = providerWords(link);
    const found =
      refusalInError(status, bodyText(link)) ??
      refusalInError(status, `${words} ${String(link.message ?? "")}`);
    if (found)
      return {
        words,
        ...(found.category ? { category: found.category } : {}),
      };
  }
  return undefined;
}

/**
 * What a failed model call says, in the one log shape the gateway and every engine write
 * (`shared/model-call-log.ts`): where it was read (the answer's status, or an error event inside its
 * stream), the provider's status, type, code, message and request id, and the refusal's category.
 */
export function modelCallFailureOf(
  error: unknown,
  run?: { provider?: string; run?: string },
): ModelCallFailure {
  const chain = links(error);
  const link =
    chain.find((one) => statusOf(one) !== undefined) ??
    chain.find((one) => bodyOf(one) !== undefined) ??
    chain[0];
  if (!link) return { at: "no_answer" };
  const status = statusOf(link);
  const fields = errorFieldsOf(bodyOf(link) ?? text(link.message));
  const headers = link.headers as
    | { get(name: string): string | null }
    | Record<string, string>
    | undefined;
  const requestId =
    text(link.request_id) ??
    text(link.requestID) ??
    (headers && typeof (headers as { get?: unknown }).get === "function"
      ? requestIdOf(headers as { get(name: string): string | null })
      : (text(
          (headers as Record<string, string> | undefined)?.["x-request-id"],
        ) ??
        text((headers as Record<string, string> | undefined)?.["request-id"])));
  const refused = refusalOf(error);
  return {
    at:
      status !== undefined
        ? "status"
        : bodyOf(link) !== undefined
          ? "stream"
          : "no_answer",
    ...(status !== undefined ? { status } : {}),
    ...fields,
    ...(fields.message ? {} : { message: providerWords(link) }),
    ...(requestId ? { requestId } : {}),
    ...(refused ? { refusal: refused.category ?? "declined" } : {}),
    ...(run?.provider ? { provider: run.provider } : {}),
    ...(run?.run ? { run: run.run } : {}),
  };
}

/** A declined run's RUN_ERROR: category "refusal", and what the provider said about it. */
function declinedFailure(declined: ModelDeclinedError): RunFailure {
  const metadata = declinedMetadata(declined.details);
  return {
    message: declined.message,
    code: MODEL_REFUSED,
    category: "refusal",
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
  };
}

export type FailureContext = {
  /** Who serves the model, by the name a person knows it by. See `providerName`. */
  provider: string;
  /** Where the model is dialled, for the unreachable sentence. */
  baseUrl?: string;
};

/**
 * The RUN_ERROR a failed run ends with. Never throws: every run ends with a terminal event, and the
 * error itself goes to the log.
 */
export function runFailure(
  error: unknown,
  context: FailureContext,
): RunFailure {
  const chain = links(error);

  for (const link of chain) {
    if (link instanceof HarnessRunError) {
      const category =
        typeof link.category === "string"
          ? (link.category as ErrorCategory)
          : undefined;
      return {
        message: link.message,
        ...(link.code ? { code: link.code } : {}),
        ...(category ? { category } : {}),
      };
    }
    if (link instanceof MessageTooLongError) {
      return {
        message: link.message,
        code: MODEL_MESSAGE_TOO_LONG,
        category: "invalid_request",
      };
    }
    if (link instanceof WindowTooSmallError) {
      return {
        message: link.message,
        code: MODEL_WINDOW_TOO_SMALL_CODE,
        category: "invalid_request",
      };
    }
    if (link instanceof ModelDeclinedError) return declinedFailure(link);
    // Every recovery from the output limit used up (output-limit.ts): said in its own words, which
    // the server shows as they are, in the run's usual failure notice. No provider refused anything.
    if (link instanceof OutputLimitError) return { message: link.message };
  }
  // The gateway's refusal, where nothing read it on the way (a call that didn't stream).
  const gateway = declinedByGateway(error);
  if (gateway) return declinedFailure(gateway);
  /*
   * A provider's refusal sent as an error: an HTTP status, or an error event inside its stream, in
   * the shapes the provider table says it uses (OpenAI's 400 "your prompt was flagged as potentially
   * violating our usage policy", Anthropic's "Output blocked by content filtering policy"). Found on
   * staging, PX-51: read as a malformed request, never tried again, and told as an interruption.
   */
  const refused = refusalOf(error);
  if (refused)
    return declinedFailure(
      new ModelDeclinedError(refused.words, {
        ...(refused.category ? { category: refused.category } : {}),
      }),
    );

  for (const link of chain) {
    // An error the provider sent part way through its stream has no status of its own.
    const status = statusOf(link) ?? streamedStatus(link);
    if (status === undefined) continue;
    /*
     * A proxy in front of the model's address saying nothing is there (Cloudflare's 530 "Cloudflare
     * Tunnel error" page): the address can't be reached, said as a refused connection is, never its
     * HTML page as the provider's words.
     */
    if (isUnreachedStatus(status))
      return {
        message: unreachableMessage(shownAddress(context.baseUrl)),
        code: MODEL_UNREACHABLE,
      };
    const words = providerWords(link);
    const category = categoryFor(
      status,
      providerKind(link),
      `${words} ${String(link.message ?? "")}`,
    );
    if (category === "billing_error") {
      const name = context.provider;
      const who = name === "Your model provider" ? "your model provider" : name;
      return {
        message:
          `${name} didn't answer: the account is out of credit or has reached its spending limit. ` +
          `Add credit or raise the limit with ${who}, then try again. ${name} said: "${words}"`,
        code: MODEL_BILLING,
        category,
      };
    }
    // The status in the spelling the server reads first (`STATUS` in provider-refusal.ts), and
    // agent-langgraph-agui's: "Error code: 400 - <the provider's words>".
    return {
      message: `Error code: ${status} - ${words}`,
      code:
        category === "authentication_failed"
          ? MODEL_AUTH_REQUIRED
          : MODEL_REFUSED,
      category,
    };
  }

  if (unreached(error)) {
    return {
      message: unreachableMessage(shownAddress(context.baseUrl)),
      code: MODEL_UNREACHABLE,
    };
  }

  const dropped = droppedConnection(error);
  if (dropped) {
    return {
      message: droppedMessage(dropped, context.provider),
      code: MODEL_REFUSED,
      // Not `server_error`: behind OpenBot's sign-in proxy the server lets that category decide
      // (`PROXY_DECIDES`), and the person would read that the provider is having problems.
      category: "unknown",
    };
  }

  return { message: RUN_FAILED };
}
