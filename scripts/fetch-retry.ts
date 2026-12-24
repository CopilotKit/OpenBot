/**
 * The one bounded retry for every HTTP request a CI script makes to something outside the runner
 * (GitHub's API, a registry, a release asset, another project's published file), and the one place
 * a CI script's `fetch` meets a rate limit. scripts/gh.sh is the same for the `gh` CLI.
 *
 * A download in CI failed to connect once on 10 Dec 2026 and turned a main branch red. A request
 * that throws (refused, reset, timed out, DNS) or answers 408 or 5xx is tried again, five tries in
 * all, waiting a random time up to 1, 2, 4 and 8 seconds between them (full jitter, as the AWS
 * Builders' Library draws it). So is a good answer whose JSON body ends early or doesn't parse
 * (readJson): its body is read here, so the caller's `.json()` gets a whole one. Any other answer,
 * good or bad, is returned as it
 * is for the caller to judge. After the last try the last error is thrown as it was, or the last
 * answer returned, so a caller that needs the request still fails, on the error itself. Each retry
 * says so on stderr (the request, why, the try, the wait), so a job's log shows a blip it rode out.
 * scripts/ci-downloads.test.ts holds every CI script, and every github-script step, to it or to
 * scripts/gh.sh: github-script's own client tries nothing again unless told to, and then without
 * jitter or a rate limit's wait (Publish release's classify died on one connect timeout, 17 Dec 2026).
 *
 * A RATE LIMIT (a 429, or a 403 that says so) is waited out as GitHub documents it
 * (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api, read 11 Dec
 * 2026), and as OpenAI's, Anthropic's and Google's APIs ask too: `retry-after` when given; with the
 * hour's requests spent (`x-ratelimit-remaining: 0`), until `x-ratelimit-reset`; otherwise at least
 * a minute, doubling. A second later, as this did before, only spends tries (the primary limit's
 * reset can be most of an hour away) and, GitHub warns, can get the token banned. Every wait
 * together is capped (`maxRateLimitWaitMs`, default GH_RATE_LIMIT_MAX_WAIT seconds or 900); past
 * it the rate-limited answer is returned, which `rateLimited` names for the caller.
 *
 * THE RESERVE. A low-priority caller (a scheduled sweep) keeps RESERVE_PERCENT of the token's
 * hourly limit for the checks people wait on: `belowReserve` reads it from any GitHub answer's
 * headers, so the sweep and its watches share one rule, a share of the reported limit (a bigger
 * plan scales), not a count of their own.
 */
export type Fetcher = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export type RetryOptions = {
  tries?: number;
  firstDelayMs?: number;
  /** Each try's own limit, so a request that hangs is a failure that is tried again. */
  timeoutMs?: number;
  fetcher?: Fetcher;
  wait?: (ms: number) => Promise<void>;
  /** The most milliseconds every rate-limit wait together may take; 0 never waits. */
  maxRateLimitWaitMs?: number;
  /** The clock, in seconds, a reset is measured from. */
  nowSeconds?: () => number;
  /** A draw in [0, 1) for each wait. Default: Math.random. */
  random?: () => number;
  /** Where each retry is said, a line at a time. Default: stderr, so it shows in a job's log. */
  log?: (line: string) => void;
};

/**
 * The request as a log line names it: its method, and its address without the query, which can
 * carry a signed URL's credentials.
 */
function named(input: string | URL, init: RequestInit): string {
  const method = (init.method ?? "GET").toUpperCase();
  try {
    const url = new URL(String(input));
    return `${method} ${url.origin}${url.pathname}`;
  } catch {
    return `${method} ${String(input).split("?")[0]}`;
  }
}

const inSeconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

const RETRIED = new Set([408, 500, 502, 503, 504, 522, 524]);

/** The share of the token's hourly limit a scheduled sweep leaves for the checks people wait on. */
export const RESERVE_PERCENT = 30;

/** The rate-limit count an answer of GitHub's carries (`x-ratelimit-*`), when it carries one. */
export type Quota = {
  remaining: number;
  limit: number;
  /** Epoch seconds. */
  reset: number;
  resource?: string;
};

export function quotaOf(
  headers: Headers | Record<string, string>,
): Quota | undefined {
  const get = (name: string) =>
    headers instanceof Headers
      ? headers.get(name)
      : (headers[name] ?? headers[name.toLowerCase()]);
  const remaining = Number(get("x-ratelimit-remaining") ?? Number.NaN);
  const limit = Number(get("x-ratelimit-limit") ?? Number.NaN);
  if (!Number.isFinite(remaining) || !Number.isFinite(limit) || limit <= 0)
    return undefined;
  return {
    remaining,
    limit,
    reset: Number(get("x-ratelimit-reset") ?? 0),
    resource: get("x-ratelimit-resource") ?? undefined,
  };
}

/** Under the reserve: fewer than `percent` of the limit left. Unknown is never under. */
export function belowReserve(
  quota: Quota | undefined,
  percent = RESERVE_PERCENT,
): boolean {
  return quota !== undefined && quota.remaining * 100 < percent * quota.limit;
}

/** Why a call is not made: the hour's count, the reserve, and when it resets. */
export function reserveText(quota: Quota, percent = RESERVE_PERCENT): string {
  return `the token has ${quota.remaining} of its ${quota.limit} requests left this hour, under the ${percent}% kept for the checks people wait on`;
}

/**
 * How long to wait, in seconds, before calling again when an answer is a rate limit, in GitHub's
 * documented order: `retry-after` when it is given; `x-ratelimit-reset` when the quota is spent
 * (`x-ratelimit-remaining: 0`); otherwise at least a minute, doubling with each retry (`attempt`
 * from 0), plus up to a tenth more at random (`random`, a draw in [0, 1)), as scripts/gh.sh adds,
 * so jobs a limit hit together don't call again together. What GitHub asks for is kept as it is. A
 * 403 or 429 that is neither (a 403 for want of permission) is not a rate limit: undefined.
 */
export function rateLimitWait(
  status: number,
  headers: Record<string, string>,
  body: string,
  attempt: number,
  nowSeconds: number,
  random: number = Math.random(),
): number | undefined {
  if (status !== 403 && status !== 429) return undefined;
  const after = Number(headers["retry-after"]);
  if (headers["retry-after"] !== undefined && Number.isFinite(after))
    return Math.max(after, 1);
  if (headers["x-ratelimit-remaining"] === "0") {
    const reset = Number(headers["x-ratelimit-reset"]);
    if (Number.isFinite(reset)) return Math.max(reset - nowSeconds, 1);
  }
  if (status === 429 || /rate limit|abuse detection/i.test(body)) {
    const least = 60 * 2 ** attempt;
    return least + Math.round((least / 10) * random);
  }
  return undefined;
}

/** Whether an answer is a rate limit (after fetchWithRetry waited all it may). */
export async function rateLimited(response: Response): Promise<boolean> {
  if (response.status !== 403 && response.status !== 429) return false;
  const body = await response
    .clone()
    .text()
    .catch(() => "");
  return (
    rateLimitWait(response.status, headersOf(response.headers), body, 0, 0) !==
    undefined
  );
}

/** A response's headers as a plain record, lower-cased as fetch gives them. */
function headersOf(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

/**
 * A good answer whose body is JSON, read whole and parsed here, inside the retry, so one cut short
 * is a blip tried again rather than a caller's `await response.json()` failing after the retry is
 * over. GitHub's servers have closed connections before an answer ended (GraphQL, 26 Jul 2026:
 * "Requests that failed generally succeeded when retried", githubstatus.com), and a Guards sweep
 * that shares these rules died on one (gh's "unexpected end of JSON input", 17 Dec 2026). `whole` is the answer
 * as it came, its body already read and known to parse; `why` says what was wrong with it.
 */
async function readJson(
  response: Response,
  init: RequestInit,
): Promise<
  { whole: Response; why?: undefined } | { whole?: undefined; why: string }
> {
  const type = response.headers.get("content-type") ?? "";
  if (
    !response.ok ||
    response.status === 204 ||
    response.status === 205 ||
    (init.method ?? "GET").toUpperCase() === "HEAD" ||
    !/[/+]json\b/i.test(type)
  )
    return { whole: response };
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    return {
      why: `the answer ended before its body did (${error instanceof Error ? error.message : String(error)})`,
    };
  }
  try {
    JSON.parse(text);
  } catch (error) {
    return {
      why: `the answer's JSON is cut short or broken, ${text.length} characters (${error instanceof Error ? error.message : String(error)})`,
    };
  }
  // The body is decoded text now: its transfer headers no longer describe it.
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  const whole = new Response(text, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
  Object.defineProperty(whole, "url", { value: response.url });
  return { whole };
}

const defaultMaxWaitMs = () => {
  const seconds = Number(process.env.GH_RATE_LIMIT_MAX_WAIT);
  return Number.isFinite(seconds) && process.env.GH_RATE_LIMIT_MAX_WAIT !== ""
    ? seconds * 1000
    : 900_000;
};

export async function fetchWithRetry(
  input: string | URL,
  init: RequestInit = {},
  options: RetryOptions = {},
): Promise<Response> {
  const tries = options.tries ?? 5;
  const firstDelay = options.firstDelayMs ?? 1000;
  const timeout = options.timeoutMs ?? 30_000;
  // not a download: the one call of the global fetch, inside the retry itself.
  const fetcher: Fetcher = options.fetcher ?? ((i, n) => fetch(i, n));
  const wait = options.wait ?? ((ms: number) => Bun.sleep(ms));
  const maxWait = options.maxRateLimitWaitMs ?? defaultMaxWaitMs();
  const now = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const random = options.random ?? Math.random;
  const log = options.log ?? ((line: string) => console.error(line));
  const request = named(input, init);
  let limitedWaits = 0;
  let waitedMs = 0;
  for (let attempt = 1; ; attempt++) {
    // A random wait up to the doubling ceiling (full jitter): every job a blip failed together
    // doesn't ask again in the same second. Drawn here, not with shared/retry-wait.ts: workflows
    // check this file out on its own (images.yml, release-freeze.yml).
    let pause = Math.round(firstDelay * 2 ** (attempt - 1) * random());
    let why: string;
    try {
      const signal = init.signal
        ? AbortSignal.any([init.signal, AbortSignal.timeout(timeout)])
        : AbortSignal.timeout(timeout);
      const response = await fetcher(input, { ...init, signal });
      // A 429 from a host that says no more (no `retry-after`, no GitHub count) is a blip, tried
      // again on the short backoff below, as before.
      const bare429 =
        response.status === 429 &&
        !response.headers.has("retry-after") &&
        !response.headers.has("x-ratelimit-limit");
      if (bare429) {
        if (attempt >= tries) {
          log(`${request}: HTTP 429, ${tries} times in a row.`);
          return response;
        }
        why = "HTTP 429";
        await response.body?.cancel();
      } else if (response.status === 403 || response.status === 429) {
        const body = await response
          .clone()
          .text()
          .catch(() => "");
        const seconds = rateLimitWait(
          response.status,
          headersOf(response.headers),
          body,
          limitedWaits,
          now(),
          random(),
        );
        if (seconds === undefined) return response;
        if (attempt >= tries || waitedMs + seconds * 1000 > maxWait) {
          log(
            `${request}: HTTP ${response.status}, a rate limit, and waiting ${seconds}s more would pass this call's tries or its ${Math.round(maxWait / 1000)}s cap (waited ${Math.round(waitedMs / 1000)}s). Giving up.`,
          );
          return response;
        }
        limitedWaits++;
        pause = seconds * 1000;
        waitedMs += pause;
        why = `HTTP ${response.status}, a rate limit; waiting as GitHub asks`;
        await response.body?.cancel();
      } else if (!RETRIED.has(response.status)) {
        const read = await readJson(response, init);
        if (read.whole) return read.whole;
        if (attempt >= tries) {
          log(`${request}: ${read.why}, ${tries} times in a row.`);
          throw new Error(
            `${request}: the answer was cut short ${tries} times in a row: ${read.why}`,
          );
        }
        why = read.why;
      } else {
        if (attempt >= tries) {
          log(`${request}: HTTP ${response.status}, ${tries} times in a row.`);
          return response;
        }
        why = `HTTP ${response.status}`;
        await response.body?.cancel();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (attempt >= tries) {
        // The caller gets the error itself, as the last try threw it.
        log(`${request}: ${message}, ${tries} times in a row.`);
        throw error;
      }
      why = message;
    }
    log(
      `${request}: ${why} (try ${attempt} of ${tries}). Trying again in ${inSeconds(pause)}.`,
    );
    await wait(pause);
  }
}
