/**
 * The one bounded retry for every HTTP request a CI script makes to something outside the runner
 * (GitHub's API, a registry, a release asset, another project's published file).
 *
 * A download in CI failed to connect once on 10 Dec 2026 and turned a main branch red. A request
 * that throws (refused, reset, timed out, DNS) or answers 408, 429 or 5xx is tried again, five
 * tries in all, waiting 1, 2, 4 and 8 seconds between them; any other answer, good or bad, is
 * returned as it is for the caller to judge. After the last try the last error is thrown, or the
 * last answer returned, so a caller that needs the request still fails. scripts/ci-downloads.test.ts
 * holds every CI script to it.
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
};

const RETRIED = new Set([408, 429, 500, 502, 503, 504, 522, 524]);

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
  for (let attempt = 1; ; attempt++) {
    try {
      const signal = init.signal
        ? AbortSignal.any([init.signal, AbortSignal.timeout(timeout)])
        : AbortSignal.timeout(timeout);
      const response = await fetcher(input, { ...init, signal });
      if (!RETRIED.has(response.status) || attempt >= tries) return response;
      await response.body?.cancel();
    } catch (error) {
      if (attempt >= tries)
        throw new Error(
          `${String(input)} failed: ${error instanceof Error ? error.message : String(error)}, ${tries} times in a row.`,
        );
    }
    await wait(firstDelay * 2 ** (attempt - 1));
  }
}
