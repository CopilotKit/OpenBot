/**
 * OpenBot's one retry policy for a model call, and the one reading of a provider's answer that
 * decides it: TEMPORARY (asked again, after a wait) or NEEDS THE PERSON (never asked again; the
 * person has to add credit, wait out a daily quota or fix a key).
 *
 * ONE OWNER. Every engine reads this: the built-in Bot on the server (`agents/model-retry.ts`), the
 * LangGraph TypeScript engine (`agent-langgraph-ts/src/retry.ts`), the model gateway every other
 * engine and every connected Bot calls through, and the LangGraph Python engine through its twin
 * `model_retry.py`, which reads the same numbers and patterns from `model-retry.json` and is tested
 * on the same real answers (`fixtures/provider-answers.json`). Before this there were three copies,
 * rule for rule, and each had drifted from Claude Code's numbers the same way.
 *
 * WHAT THE LEADERS DO, AND SO WHAT THIS DOES (each read 2026-12-09):
 *  - Claude Code retries server errors, overloads, timeouts, dropped connections and temporary 429
 *    throttles up to 10 times with exponential backoff from 500 ms to 32 s, a stalled stream or a
 *    request that never got its response headers once, and never a spend-limit 429 ("which isn't a
 *    throttle"). While it waits it shows "Retrying in Ns · attempt x/y". In an unattended session it
 *    may keep waiting out 429s and 529s, and it stops on a spend limit, on exhausted credits and on
 *    `x-should-retry: false` (code.claude.com/docs/en/errors, "Automatic retries").
 *  - Anthropic: a tier spend-cap 429 has no `retry-after` and "keeps failing until access resumes"
 *    (`error_code: enforced_spend_limit_reached`); its SDKs follow `x-should-retry` and wait as long
 *    as `retry-after` says (platform.claude.com/docs/en/api/errors).
 *  - OpenAI: its SDKs retry 408, 409, 429 and 5xx twice (github.com/openai/openai-node, "Retries");
 *    `insufficient_quota` is billing, not a rate limit (developers.openai.com/api/docs/guides/error-codes).
 *  - Google: retry 429 RESOURCE_EXHAUSTED and 503 with backoff and jitter, never 400, 402 or 403
 *    (aistudio.google.com/docs/troubleshooting); requests-per-day quotas reset at midnight Pacific
 *    (aistudio.google.com/docs/rate-limits). Gemini answers EVERY limit, a per-minute one too, with
 *    "You exceeded your current quota, please check your plan and billing details", and says which
 *    limit in its `QuotaFailure` (`quotaId: …PerMinute`, `…PerDay`) and how long to wait in its body
 *    ("Please retry in 10.2s", `RetryInfo.retryDelay`), not in a header. Read as words alone, a
 *    ten-second throttle was "out of credit" and never retried: found on OpenBot Cloud, 2026-12-09.
 *  - The Vercel AI SDK retries every 429, quota ones too, ignores `x-should-retry`, and falls back to
 *    its own backoff for a `retry-after` over 60 s (ai 6.0.266, `getRetryDelayInMs`). So a model this
 *    policy wraps has the SDK's own retries off, and what it hands up is marked not to retry.
 */
import policyJson from "./model-retry.json";

export type FailureKind =
  | "throttled"
  | "server"
  | "dropped"
  | "stalled"
  | "unreached";

/** Whether somebody is watching the run: an unattended one (a routine, a task) may wait longer. */
export type RunMode = "attended" | "unattended";

/** Why a provider's answer needs the person: no retry brings it back. */
export type NeedsPersonReason =
  /** Out of credit, at a spend or usage limit, or a plan with no quota for the model at all. */
  | "spend"
  /** A daily quota, which resets once a day: Gemini's per-day limits, OpenAI's RPD, free tiers. */
  | "daily_quota"
  /** 402 Payment Required. */
  | "billing"
  /** 401 or 403: a key or a sign-in the provider would not take. */
  | "key"
  /**
   * The provider is not set up to serve this model for this account, whatever status it said it
   * with: a router with no provider key for the model, a plan or region the model needs. Only the
   * person (or their admin) fixes it, in the provider's account, or by choosing another model.
   */
  | "setup";

export type SortedAnswer =
  | { class: "temporary"; kind: FailureKind; askedMs?: number }
  | { class: "needs_person"; reason: NeedsPersonReason }
  /** Anything else: a request the provider can't take, a stop, a bug. Not retried. */
  | { class: "other" };

/** A failure worth asking again for: its kind, and the wait the provider asked for, if it did. */
export type Passing = { kind: FailureKind; askedMs?: number };

type Policy = {
  retries: number;
  triesByKind: Record<FailureKind, number>;
  firstWaitMs: number;
  longestWaitMs: number;
  jitter: number;
  longestAskedWaitMs: Record<RunMode, number>;
  patterns: Record<
    | "silent"
    | "spent"
    | "spentKinds"
    | "setup"
    | "setupKinds"
    | "notSpent"
    | "tooLong"
    | "notTooLong"
    | "tooLarge"
    | "wrongKey"
    | "daily"
    | "throttleKinds"
    | "serverKinds"
    | "googleQuota"
    | "googlePerMinute"
    | "googleNoQuota"
    | "brokenWords",
    string
  >;
  brokenCodes: string[];
  unreachedStatuses: number[];
  unreachedCodes: string[];
};

export const RETRY_POLICY = policyJson as unknown as Policy;

/** How many times a failed call is asked again, at most: Claude Code's ten. */
export const RETRIES = RETRY_POLICY.retries;

const pattern = (name: keyof Policy["patterns"]) =>
  new RegExp(RETRY_POLICY.patterns[name], "i");
const SILENT = pattern("silent");
const SPENT = pattern("spent");
const SPENT_KINDS = pattern("spentKinds");
const SETUP = pattern("setup");
const SETUP_KINDS = pattern("setupKinds");
const NOT_SPENT = pattern("notSpent");
const TOO_LONG = pattern("tooLong");
const NOT_TOO_LONG = pattern("notTooLong");
const TOO_LARGE = pattern("tooLarge");

/** Whether a provider's words say the request is too long for its model: the one list of them. */
export function saysTooLong(text: string): boolean {
  return TOO_LONG.test(text) && !NOT_TOO_LONG.test(text);
}

/** Whether a provider's words, or a proxy's in front of it, say the request is too big in bytes. */
export function saysTooLarge(text: string): boolean {
  return TOO_LARGE.test(text);
}

const WRONG_KEY = pattern("wrongKey");
const DAILY = pattern("daily");
const THROTTLE_KINDS = pattern("throttleKinds");
const SERVER_KINDS = pattern("serverKinds");
const GOOGLE_QUOTA = pattern("googleQuota");
const GOOGLE_NO_QUOTA = pattern("googleNoQuota");
const BROKEN_WORDS = pattern("brokenWords");
const BROKEN_CODES = new Set(RETRY_POLICY.brokenCodes);
const UNREACHED_STATUSES = new Set(RETRY_POLICY.unreachedStatuses);
const UNREACHED_CODES = new Set(RETRY_POLICY.unreachedCodes);

/**
 * Whether a status is a proxy in front of the model's address saying nothing is there (Cloudflare's
 * 521, 522, 523 and 530): the address is down or gone, not a provider having a moment.
 */
export function isUnreachedStatus(status: number | undefined): boolean {
  return status !== undefined && UNREACHED_STATUSES.has(status);
}

/** The AG-UI CUSTOM event a run sends while it waits to ask its model again. */
export const RECONNECTING = "openbot.reconnecting";
/** The AG-UI CUSTOM event a run sends once the model's answer is coming again. */
export const RECONNECTED = "openbot.reconnected";

/**
 * What a step is asked when its answer broke after it had begun to speak: its words so far as its
 * own message, then this, Anthropic's documented way to carry on an interrupted stream
 * (platform.claude.com/docs/en/build-with-claude/streaming, "Error recovery"). Written for the model.
 */
export const CONTINUE =
  "Your previous response was interrupted by a dropped connection right after the words above. Continue from exactly where it left off. Do not repeat anything you already said.";

/* ------------------------------------------------------------------------------------------------
 * Reading one answer.
 * ---------------------------------------------------------------------------------------------- */

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;
}

/** A header from either shape an SDK keeps them in: `Headers`, or a plain record. */
export function headerOf(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  const get = (headers as { get?: unknown }).get;
  const value =
    typeof get === "function"
      ? (get.call(headers, name) as unknown)
      : Object.entries(headers as Record<string, unknown>).find(
          ([key]) => key.toLowerCase() === name,
        )?.[1];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

const UNIT_MS: Record<string, number> = {
  h: 3_600_000,
  m: 60_000,
  s: 1000,
  ms: 1,
};

/**
 * A duration as a provider writes it, in milliseconds: Google's "8h20m31.19s", "10.23s" and
 * "326.4ms", OpenAI's "7m12s" and "20ms", or a bare number with its unit in words ("2 seconds").
 */
export function durationMs(
  text: string,
  unitWord?: string,
): number | undefined {
  const bare = /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text)
    ? Number(text)
    : undefined;
  if (bare !== undefined && Number.isFinite(bare)) {
    const unit = (unitWord ?? "s").toLowerCase();
    const scale =
      unit.startsWith("ms") || unit.startsWith("milli")
        ? 1
        : unit.startsWith("m")
          ? 60_000
          : unit.startsWith("h")
            ? 3_600_000
            : 1000;
    return Math.ceil(bare * scale);
  }
  let total = 0;
  let found = false;
  for (const [, value, unit] of text.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/gi)) {
    total += Number(value) * (UNIT_MS[(unit ?? "").toLowerCase()] ?? 0);
    found = true;
  }
  return found ? Math.ceil(total) : undefined;
}

/**
 * How long the provider asked to wait: `retry-after-ms`, then `retry-after` (seconds or an HTTP
 * date), then the body's own words, as Google sends it (`"retryDelay": "39s"`, "Please retry in
 * 10.2s") and others write it ("try again in 7m12s", "try again after 2 seconds").
 */
export function askedWaitMs(
  headers: unknown,
  text: string,
  now: () => number = Date.now,
): number | undefined {
  const finer = Number(headerOf(headers, "retry-after-ms"));
  if (
    headerOf(headers, "retry-after-ms") !== undefined &&
    Number.isFinite(finer) &&
    finer >= 0
  )
    return Math.ceil(finer);
  const asked = headerOf(headers, "retry-after");
  if (asked !== undefined) {
    if (/^\d+(?:\.\d+)?$/.test(asked)) return Math.ceil(Number(asked) * 1000);
    const at = Date.parse(asked);
    if (!Number.isNaN(at)) return Math.max(0, at - now());
  }
  const delay = /"retryDelay"\s*:\s*"([^"]+)"/i.exec(text)?.[1];
  if (delay) {
    const ms = durationMs(delay);
    if (ms !== undefined) return ms;
  }
  const said =
    /(?:retry|try again)\s+(?:in|after)\s+~?((?:\d+(?:\.\d+)?(?:e[+-]?\d+)?)(?:(?:ms|h|m|s)(?:\d+(?:\.\d+)?(?:ms|h|m|s))*)?)\s*(milliseconds?|ms|seconds?|secs?|minutes?|mins?|hours?)?/i.exec(
      text,
    );
  if (said?.[1]) return durationMs(said[1], said[2]);
  return undefined;
}

/**
 * Whether a 429 (or a refusal of no status that names a limit) is a quota the person has to deal
 * with, and which, or undefined when it is a throttle that passes.
 */
export function quotaOf(
  text: string,
  kinds = "",
): "spend" | "daily_quota" | undefined {
  // Claude Code's "Server is temporarily limiting requests (not your usage limit)".
  if (NOT_SPENT.test(text)) return undefined;
  // Google says which limit in its QuotaFailure; its message says "billing" for every one of them.
  if (GOOGLE_QUOTA.test(text)) {
    if (GOOGLE_NO_QUOTA.test(text)) return "spend";
    if (DAILY.test(text)) return "daily_quota";
    return undefined;
  }
  if (SPENT_KINDS.test(kinds) || SPENT.test(text)) return "spend";
  if (DAILY.test(text)) return "daily_quota";
  return undefined;
}

/**
 * Whether the provider says it is not set up to serve this model for this account: a router with no
 * provider key for the model, a plan, subscription or region the model needs. FOUND ON OPENBOT CLOUD,
 * 2026-12-15: a person's router answered `503 {"error":{"type":"service_unavailable","code":
 * "no_providers_configured","message":"No provider key is set up for any provider that has this
 * model. Add keys from more providers in Keys."}}`; read by its status it was an outage, asked again
 * eleven times, and the run ended "the provider is overloaded".
 */
export function isSetupProblem(text: string, kinds = ""): boolean {
  return SETUP.test(text) || SETUP_KINDS.test(kinds);
}

/**
 * THE ONE RULE for an answer whose status looks temporary (a 408, 409, 429, 5xx, or an error part way
 * through a stream): words that say only the person can fix it decide before the status. A limit or
 * spend cap, a key, or a setup the provider lacks is never asked again, whatever status it came with
 * (Claude Code ends the turn at once on a plan's limit and never retries what isn't a throttle or an
 * outage; Google never retries FAILED_PRECONDITION; code.claude.com/docs/en/errors, aip.dev/194).
 */
export function personMustFix(
  text: string,
  kinds = "",
): NeedsPersonReason | undefined {
  const quota = quotaOf(text, kinds);
  if (quota) return quota;
  if (WRONG_KEY.test(text) || WRONG_KEY.test(kinds)) return "key";
  if (isSetupProblem(text, kinds)) return "setup";
  return undefined;
}

/** One answer a provider gave: its HTTP status, its headers, and everything it said. */
export type ProviderAnswer = {
  status?: number;
  headers?: unknown;
  /** The body and the message together, as text. */
  text: string;
  /** The kinds its error body names: Anthropic's `type`, OpenAI's `type` and `code`, Google's `status`. */
  kinds?: string;
};

/**
 * One answer, sorted. A provider's own answer with a status is read here, by the model gateway as
 * it passes, and by every engine from the error its SDK threw (`sortModelFailure`).
 */
export function sortProviderAnswer(
  answer: ProviderAnswer,
  now: () => number = Date.now,
): SortedAnswer {
  const { status, headers, text } = answer;
  const kinds = (answer.kinds ?? "").toLowerCase();
  const toldNotTo = headerOf(headers, "x-should-retry") === "false";
  /*
   * OpenBot's gateway gave up on a provider that went silent, and says not to retry so no SDK asks
   * three times over: this policy streams a stall again once, as Claude Code does.
   */
  if (SILENT.test(text)) return { class: "temporary", kind: "stalled" };
  if (status === undefined) return { class: "other" };
  if (status === 429) {
    const mustFix = personMustFix(text, kinds);
    if (mustFix) return { class: "needs_person", reason: mustFix };
    // Groq answers a request bigger than its per-minute token limit with a 429: never fits.
    if (toldNotTo || saysTooLarge(text) || saysTooLong(text))
      return { class: "other" };
    const askedMs = askedWaitMs(headers, text, now);
    return {
      class: "temporary",
      kind: "throttled",
      ...(askedMs !== undefined ? { askedMs } : {}),
    };
  }
  if (status === 402) return { class: "needs_person", reason: "billing" };
  if (status >= 400 && status < 500 && status !== 408 && status !== 409) {
    const quota = quotaOf(text, kinds);
    if (quota) return { class: "needs_person", reason: quota };
    /*
     * A key the provider won't take: a 401 or 403, or a 400 that says so, as Gemini ("API key not
     * valid", `API_KEY_INVALID`) and xAI ("Incorrect API key provided") answer it.
     */
    if (
      status === 401 ||
      status === 403 ||
      WRONG_KEY.test(text) ||
      WRONG_KEY.test(kinds)
    )
      return { class: "needs_person", reason: "key" };
    if (isSetupProblem(text, kinds))
      return { class: "needs_person", reason: "setup" };
    // Every other 4xx: the same request is refused again. Never asked again, whatever it says.
    return { class: "other" };
  }
  /*
   * A 408, a 409 or a 5xx: what it says decides before its status. FOUND ON OPENBOT CLOUD, 2026-12-14:
   * OpenAI's ChatGPT plan answers its usage limit with a 500 (`{"error":{"message":"The usage limit
   * has been reached", "type":"server_error"}}`, a 429 on 2026-12-09). Read by its status alone it
   * was a server error, asked again ten times, and the run carried on twice more: 33 calls and eight
   * to ten minutes, in 135 runs in six hours, to end "the provider is overloaded". A limit, a spend
   * cap or a key needs the person whatever status it comes with: Claude Code ends the turn at once
   * on a plan's limit ("You've hit your 5-hour limit · resets 3:10pm"), with no retries, measured from
   * its own transcripts on 2026-12-14, and stops even its unattended watchdog on a spend limit
   * (code.claude.com/docs/en/errors, "When the retry watchdog stops retrying").
   */
  const mustFix = personMustFix(text, kinds);
  if (mustFix) return { class: "needs_person", reason: mustFix };
  if (toldNotTo) return { class: "other" };
  /*
   * A proxy in front of the model's address saying nothing is there: Cloudflare's 530 "Cloudflare
   * Tunnel error" page for a person's own model address whose tunnel was down (OpenBot Cloud,
   * 2026-12-14: asked again as a server error until the run's 15-minute stall check ended it). Asked
   * again as briefly as a refused connection (`unreached`, two tries, as OpenAI's SDKs retry a
   * connection error twice), then the person is told their model's address can't be reached.
   */
  if (isUnreachedStatus(status))
    return { class: "temporary", kind: "unreached" };
  if (status === 408 || status === 409 || status >= 500) {
    const askedMs = askedWaitMs(headers, text, now);
    return {
      class: "temporary",
      kind: "server",
      ...(askedMs !== undefined ? { askedMs } : {}),
    };
  }
  return { class: "other" };
}

/* ------------------------------------------------------------------------------------------------
 * Reading a thrown error, in any SDK's shape.
 * ---------------------------------------------------------------------------------------------- */

type Link = Record<string, unknown>;

/**
 * The error and everything it wraps: `cause`, the AI SDK's `RetryError` (`errors`, `lastError`),
 * an `AggregateError`'s `errors`. At most sixteen, each once.
 */
export function errorLinks(error: unknown): Link[] {
  const found: Link[] = [];
  const queue: unknown[] = [error];
  while (queue.length > 0 && found.length < 16) {
    const next = queue.shift();
    if (!next || typeof next !== "object" || found.includes(next as Link))
      continue;
    const link = next as Link;
    found.push(link);
    queue.push(link.cause, link.lastError);
    if (Array.isArray(link.errors)) queue.push(...link.errors);
  }
  return found;
}

/** The status a link carries, as each SDK keeps it: AI SDK `statusCode`, OpenAI's and Anthropic's `status`. */
function statusOf(link: Link): number | undefined {
  for (const value of [
    link.statusCode,
    link.status,
    asRecord(link.response)?.status,
  ]) {
    if (typeof value === "number" && value >= 400 && value <= 599) return value;
  }
  return undefined;
}

function headersOf(link: Link): unknown {
  return (
    link.responseHeaders ?? link.headers ?? asRecord(link.response)?.headers
  );
}

/** Everything a link says about itself: its message and its body, whatever shape the body has. */
function textOf(link: Link): string {
  const parts: string[] = [];
  if (typeof link.message === "string") parts.push(link.message);
  for (const value of [link.responseBody, link.body, link.error, link.data]) {
    if (typeof value === "string") parts.push(value);
    else if (value && typeof value === "object" && !(value instanceof Error)) {
      try {
        parts.push(JSON.stringify(value));
      } catch {
        // Its message is enough.
      }
    }
  }
  return parts.join(" ");
}

/** An HTTP status written as an error's `code`, a number or its three digits. */
function codeStatus(value: unknown): number | undefined {
  const status =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^[45]\d\d$/.test(value)
        ? Number(value)
        : undefined;
  return status !== undefined &&
    Number.isInteger(status) &&
    status >= 400 &&
    status <= 599
    ? status
    : undefined;
}

/**
 * The HTTP status a provider's error sent inside a stream gives as its `code`, where the stream
 * itself began with a 200. Google's error object is `{"code": 503, "message": …, "status":
 * "UNAVAILABLE"}`, its `code` "the HTTP status code" (google.aip.dev/193, read 18 Dec 2026);
 * OpenRouter's is `{"code": <number>, "message": …}`, sent inside a chunk with `finish_reason:
 * "error"` once the stream began (openrouter.ai/docs/api-reference/errors, read 18 Dec 2026); and
 * LiteLLM's proxy sends `"type": "None"` beside the status as its code
 * (github.com/BerriAI/litellm/issues/3253), a string in some versions. The AI SDK's OpenAI-compatible
 * adapter keeps only `message`, `type`, `param` and `code`, so a Google 503 reached the policy as
 * `{message, code: 503}` with no kind, and was never asked again.
 */
function bodyStatusOf(link: Link): number | undefined {
  const fromCode = codeStatus(link.code);
  if (fromCode !== undefined) return fromCode;
  const bodies: unknown[] = [link.error, link.body, link.data];
  // As the AI SDK's runtime throws it: `AI SDK stream error: {…}`.
  if (typeof link.message === "string") {
    const at = link.message.indexOf("{");
    if (at >= 0 && /stream error/i.test(link.message.slice(0, at))) {
      try {
        bodies.push(JSON.parse(link.message.slice(at)));
      } catch {
        // Not JSON.
      }
    }
  }
  for (let body of bodies) {
    if (Array.isArray(body)) body = body[0];
    for (
      let level = asRecord(body), depth = 0;
      level && depth < 4;
      depth += 1
    ) {
      const status = codeStatus(level.code);
      if (status !== undefined) return status;
      level = asRecord(level.error);
    }
  }
  return undefined;
}

/** The kinds a link's error body names, from an object or a JSON string. */
function kindsOf(link: Link): string {
  const bodies: unknown[] = [link.error, link.body, link.data];
  /*
   * A provider's own error event, handed on as it is: OpenAI's Responses API puts the code on the
   * event (`{"type":"error","code":"server_error",…}`), and the AI SDK passes that event on as the
   * error (seen 18 Dec 2026: read as no kind, never asked again).
   */
  if (link.type === "error") bodies.push(link);
  if (typeof link.responseBody === "string") {
    try {
      bodies.push(JSON.parse(link.responseBody));
    } catch {
      // Not JSON.
    }
  }
  // A provider error sent inside a stream, as the AI SDK's runtime throws it.
  if (typeof link.message === "string") {
    const at = link.message.indexOf("{");
    if (at >= 0 && /stream error/i.test(link.message.slice(0, at))) {
      try {
        bodies.push(JSON.parse(link.message.slice(at)));
      } catch {
        // Not JSON.
      }
    }
  }
  const kinds: string[] = [];
  for (let body of bodies) {
    if (Array.isArray(body)) body = body[0];
    for (
      let level = asRecord(body), depth = 0;
      level && depth < 4;
      depth += 1
    ) {
      for (const value of [
        level.type,
        level.code,
        level.status,
        asRecord(level.details)?.error_code,
      ])
        if (typeof value === "string" && value !== "error") kinds.push(value);
      level = asRecord(level.error);
    }
  }
  if (typeof link.type === "string") kinds.push(link.type);
  return kinds.join(" ").toLowerCase();
}

/** The names a link goes by: its `name` and its constructor's (the SDKs' classes keep "Error"). */
function namesOf(link: Link): string {
  const made = (link as { constructor?: { name?: unknown } }).constructor?.name;
  return `${String(link.name ?? "")} ${typeof made === "string" ? made : ""}`;
}

/** Names of a stop the caller asked for, or of an answer the same request would get again. */
const NEVER_AGAIN =
  /\b(?:AbortError|OpenBotContextRoomExhausted|AI_LoadAPIKeyError|ModelDeclinedError|MessageTooLongError|ContextTooLongError|HarnessRunError)\b/;

/**
 * A thrown model-call failure, sorted: the first answer in it with a status decides, else a
 * provider's error sent part way through a stream (no status, its kind names it), else the
 * connection itself.
 */
export function sortModelFailure(
  error: unknown,
  now: () => number = Date.now,
): SortedAnswer {
  const chain = errorLinks(error);
  if (chain.some((link) => NEVER_AGAIN.test(namesOf(link))))
    return { class: "other" };
  const text = chain.map(textOf).join(" ");
  /*
   * OpenBot's model gateway saying the model declined (`[openbot_model_declined …]`): the same
   * request to the same model is declined again (Anthropic: "Re-sending a refused request to the
   * same model usually results in another refusal"). The run's own recovery tries once more without
   * the refused answer, on another model where there is one; a per-call retry never does.
   */
  if (/\[openbot_model_declined\b/.test(text)) return { class: "other" };
  if (
    chain.some((link) => /\bModelSilenceError\b/.test(namesOf(link))) ||
    SILENT.test(text)
  )
    return { class: "temporary", kind: "stalled" };
  for (const link of chain) {
    const status = statusOf(link);
    if (status === undefined) continue;
    // Every link's words: an SDK's wrapper can carry what its cause's body said.
    return sortProviderAnswer(
      { status, headers: headersOf(link), text, kinds: kindsOf(link) },
      now,
    );
  }
  // A provider's error part way through a stream that began with a 200, with its status as its code.
  for (const link of chain) {
    const status = bodyStatusOf(link);
    if (status === undefined) continue;
    return sortProviderAnswer(
      { status, headers: headersOf(link), text, kinds: kindsOf(link) },
      now,
    );
  }
  // Else its kind says.
  for (const link of chain) {
    const kinds = kindsOf(link);
    if (!kinds) continue;
    // Words before kind, as for an answer with a status: a usage limit sent as a `server_error`.
    const mustFix = personMustFix(text, kinds);
    if (mustFix) return { class: "needs_person", reason: mustFix };
    if (THROTTLE_KINDS.test(kinds))
      return { class: "temporary", kind: "throttled" };
    if (/authentication|permission|invalid_api_key/.test(kinds))
      return { class: "needs_person", reason: "key" };
    if (SERVER_KINDS.test(kinds)) return { class: "temporary", kind: "server" };
    if (/error/.test(kinds) && !/TypeError/.test(namesOf(link)))
      return { class: "other" };
  }
  for (const link of chain) {
    const code = typeof link.code === "string" ? link.code : undefined;
    if (code && UNREACHED_CODES.has(code))
      return { class: "temporary", kind: "unreached" };
    if (code && BROKEN_CODES.has(code))
      return { class: "temporary", kind: "dropped" };
  }
  for (const link of chain) {
    const names = namesOf(link);
    /*
     * A request that got no answer in time that the caller didn't set: Bun's own fetch gives up on a
     * connection idle for five minutes (`BUN_CONFIG_HTTP_IDLE_TIMEOUT`) with `TimeoutError: The
     * operation timed out.`, and the SDKs' own request timeouts. Claude Code aborts a request that
     * gets no response headers by its first-byte deadline and sends it again once.
     */
    if (/\b(?:TimeoutError|APIConnectionTimeoutError)\b/.test(names))
      return { class: "temporary", kind: "stalled" };
    if (/\bAPIConnectionError\b/.test(names))
      return { class: "temporary", kind: "dropped" };
    if (
      typeof link.message === "string" &&
      BROKEN_WORDS.test(link.message.trim())
    )
      return { class: "temporary", kind: "dropped" };
  }
  return { class: "other" };
}

/** The passing failure a model call ended with, or undefined when asking again would not help. */
export function passingFailure(
  error: unknown,
  now: () => number = Date.now,
): Passing | undefined {
  const sorted = sortModelFailure(error, now);
  return sorted.class === "temporary"
    ? {
        kind: sorted.kind,
        ...(sorted.askedMs !== undefined ? { askedMs: sorted.askedMs } : {}),
      }
    : undefined;
}

/* ------------------------------------------------------------------------------------------------
 * The tries.
 * ---------------------------------------------------------------------------------------------- */

/** How many tries each kind of failure gets, at most. */
export function triesFor(kind: FailureKind): number {
  return RETRY_POLICY.triesByKind[kind];
}

/** The timing a test may shorten, so a test of ten tries does not wait two minutes. */
export type RetryTiming = { firstWaitMs: number; longestWaitMs: number };

let timing: RetryTiming = {
  firstWaitMs: RETRY_POLICY.firstWaitMs,
  longestWaitMs: RETRY_POLICY.longestWaitMs,
};

/** Sets how long a step waits between tries. Tests only; the default is Claude Code's. */
export function useRetryTiming(next: Partial<RetryTiming>): () => void {
  const before = timing;
  timing = { ...timing, ...next };
  return () => {
    timing = before;
  };
}

export type Next = { waitMs: number; attempt: number; attempts: number };

/** One call's tries: how many it has made, and how long to wait before the next one, if any. */
export class Retries {
  private made = 0;
  private readonly byKind = new Map<FailureKind, number>();
  private readonly mode: RunMode;
  private readonly random: () => number;
  // No parameter properties: the LangGraph engine runs this file on Node's type stripping.
  constructor(mode: RunMode = "attended", random: () => number = Math.random) {
    this.mode = mode;
    this.random = random;
  }

  /** How many retries this call has made. */
  get count(): number {
    return this.made;
  }

  /**
   * The wait before the next try of a call that failed this way, or undefined when it has had its
   * tries (its kind's own number, never more than {@link RETRIES} in all), or when the provider asks
   * for a longer wait than a run like this one waits out: a minute while somebody watches, five
   * where nobody does.
   */
  next(failure: Passing): Next | undefined {
    const ofKind = this.byKind.get(failure.kind) ?? 0;
    const attempts = triesFor(failure.kind);
    if (ofKind >= attempts || this.made >= RETRIES) return undefined;
    if (
      failure.askedMs !== undefined &&
      failure.askedMs > RETRY_POLICY.longestAskedWaitMs[this.mode]
    )
      return undefined;
    this.byKind.set(failure.kind, ofKind + 1);
    this.made += 1;
    const backoff = Math.min(
      timing.longestWaitMs,
      timing.firstWaitMs * 2 ** (this.made - 1),
    );
    // A quarter either way, so a fleet that broke together does not ask again together.
    const spread = RETRY_POLICY.jitter;
    const jittered = Math.round(
      backoff * (1 - spread + this.random() * 2 * spread),
    );
    return {
      waitMs:
        failure.askedMs !== undefined && failure.askedMs > 0
          ? failure.askedMs
          : jittered,
      attempt: ofKind + 1,
      attempts,
    };
  }
}

/** Waits `ms`, or until the run is stopped, whichever comes first. */
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/**
 * Marks an error that this policy has finished with, so no retry layer above it asks again: the AI
 * SDK reads `isRetryable` on its `APICallError`, and would otherwise retry a 429 twice more.
 */
export function doneRetrying<T>(error: T): T {
  for (const link of errorLinks(error)) {
    if ("isRetryable" in link) {
      try {
        link.isRetryable = false;
      } catch {
        // A frozen error keeps its own.
      }
    }
  }
  return error;
}
